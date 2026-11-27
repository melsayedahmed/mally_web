import { billingSettingsSchema, couponEditSchema, couponSchema, endProSchema, grantProSchema, idParamSchema, paymentRequestSchema, PAYMENT_REQUEST_STATUSES, pageQuerySchema, quoteSchema, rejectPaymentSchema } from '@pfm/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import * as billing from '../services/billing.service';

/** The account's own requests: the API's rights, always filtered to the signed-in account (it never sees another's). */
const ACCOUNT = { config: { tenant: false } } as const;
const LIMITED = { config: { tenant: false, rateLimit: 'billing' } } as const;
const ADMIN = { config: { tenant: false, admin: true } } as const;
/** Base64 proof (3 MB) plus the form fields. */
const SUBMIT_BODY_LIMIT = 4_300_000;

const statusQuery = z.object({ status: z.enum(PAYMENT_REQUEST_STATUSES).optional() });
const searchQuery = z.object({ search: z.string().trim().max(120).optional() });
const requestsQuery = statusQuery.extend(pageQuerySchema.shape);
const subscribersQuery = searchQuery.extend(pageQuerySchema.shape);
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const;

/** A payment proof: private, never cached, shown inline in a sandbox (a PDF or image can't run anything). */
function sendProof(reply: FastifyReply, proof: { type: keyof typeof EXT; data: Buffer }, id: number) {
  return reply
    .header('Content-Type', proof.type)
    .header('Content-Disposition', `inline; filename="payment-proof-${id}.${EXT[proof.type]}"`)
    .header('Cache-Control', 'private, no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox")
    .send(proof.data);
}

/**
 * Plans and payments. Accounts: their plan, limits and usage, the trial, a
 * price quote, payment requests with proof, and their own proofs.
 * Administrators: settings, requests (approve / reject), coupons,
 * subscribers (grant / cancel / revoke Pro) and numbers — every change in
 * the security log.
 */
export function billingRoutes(app: FastifyInstance, db: Database) {
  const me = (req: { auth?: { userId: number } | null }) => req.auth!.userId;

  app.get('/api/billing', ACCOUNT, async (req) => ({ data: await billing.myBilling(db, me(req)) }));
  app.post('/api/billing/quote', LIMITED, async (req) => ({ data: await billing.quote(db, me(req), validate(quoteSchema, req.body)) }));
  app.post('/api/billing/trial', LIMITED, async (req) => ({ data: await billing.startTrial(db, me(req)) }));
  app.post('/api/billing/requests', { ...LIMITED, bodyLimit: SUBMIT_BODY_LIMIT }, async (req, reply) =>
    reply.status(201).send({ data: await billing.submitRequest(db, me(req), validate(paymentRequestSchema, req.body)) }),
  );
  app.post('/api/billing/requests/:id/cancel', ACCOUNT, async (req) => ({ data: await billing.cancelRequest(db, me(req), validate(idParamSchema, req.params).id) }));
  app.get('/api/billing/requests/:id/proof', ACCOUNT, async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    return sendProof(reply, await billing.proofOf(db, id, me(req)), id);
  });

  // ---------------------------------------------------------------- administration
  const audit = (req: { auth?: { userId: number } | null; ip: string }, action: string, detail: Record<string, unknown>) =>
    logSecurityEvent(db, { kind: 'admin_billing', userId: req.auth!.userId, client: req.ip, detail: { action, ...detail } });

  app.get('/api/admin/billing/stats', ADMIN, async () => ({ data: await billing.stats(db) }));
  app.post('/api/admin/billing/revenue/reset', ADMIN, async (req) => {
    const { before, after } = await billing.resetRevenue(db);
    await audit(req, 'revenue_reset', { revenueTotal: before.revenueTotal, revenueThisMonth: before.revenueThisMonth, previousBaseline: before.revenueSince, since: after.revenueSince });
    return { data: after };
  });
  app.get('/api/admin/billing/settings', ADMIN, async () => ({ data: await billing.getSettings(db) }));
  app.put('/api/admin/billing/settings', ADMIN, async (req) => {
    const s = await billing.updateSettings(db, me(req), validate(billingSettingsSchema, req.body));
    await audit(req, 'settings_updated', { monthly: s.proMonthlyPrice, annual: s.proAnnualPrice, trial: s.trialEnabled ? s.trialDays : null, grace: s.graceDays });
    return { data: s };
  });

  app.get('/api/admin/billing/requests', ADMIN, async (req) => {
    const { status, page, pageSize } = validate(requestsQuery, req.query);
    return { data: await billing.listRequests(db, status ?? null, { page, pageSize }) };
  });
  app.get('/api/admin/billing/requests/:id/proof', ADMIN, async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    return sendProof(reply, await billing.proofOf(db, id, null), id);
  });
  app.post('/api/admin/billing/requests/:id/approve', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const { request, changed } = await billing.approveRequest(db, me(req), id);
    if (changed) await audit(req, 'request_approved', { id, reference: request.reference, account: request.userId, amount: request.amount });
    return { data: request };
  });
  app.post('/api/admin/billing/requests/:id/reject', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const { request, changed } = await billing.rejectRequest(db, me(req), id, validate(rejectPaymentSchema, req.body).reason);
    if (changed) await audit(req, 'request_rejected', { id, reference: request.reference, account: request.userId });
    return { data: request };
  });

  app.get('/api/admin/billing/coupons', ADMIN, async () => ({ data: await billing.listCoupons(db) }));
  app.post('/api/admin/billing/coupons', ADMIN, async (req, reply) => {
    const c = await billing.createCoupon(db, me(req), validate(couponSchema, req.body));
    await audit(req, 'coupon_created', { id: c.id, code: c.code });
    return reply.status(201).send({ data: c });
  });
  app.patch('/api/admin/billing/coupons/:id', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const patch = validate(couponEditSchema, req.body);
    const c = await billing.editCoupon(db, id, patch);
    await audit(req, patch.active === false ? 'coupon_disabled' : 'coupon_edited', { id, code: c.code });
    return { data: c };
  });
  app.get('/api/admin/billing/coupons/:id/usage', ADMIN, async (req) => ({ data: await billing.couponUsage(db, validate(idParamSchema, req.params).id) }));

  app.get('/api/admin/billing/subscribers', ADMIN, async (req) => {
    const { search, page, pageSize } = validate(subscribersQuery, req.query);
    return { data: await billing.listSubscribers(db, search || null, { page, pageSize }) };
  });
  app.get('/api/admin/billing/subscribers/:id', ADMIN, async (req) => ({ data: await billing.userPeriods(db, validate(idParamSchema, req.params).id) }));
  app.post('/api/admin/billing/subscribers/:id/grant', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const { days, note } = validate(grantProSchema, req.body);
    const periods = await billing.grantPro(db, me(req), id, days, note);
    await audit(req, 'pro_granted', { account: id, days });
    return { data: periods };
  });
  for (const status of ['cancelled', 'revoked'] as const) {
    app.post(`/api/admin/billing/subscribers/:id/${status === 'cancelled' ? 'cancel' : 'revoke'}`, ADMIN, async (req) => {
      const { id } = validate(idParamSchema, req.params);
      const { periods, ended } = await billing.endPro(db, id, status, validate(endProSchema, req.body ?? {}).note);
      if (ended) await audit(req, status === 'cancelled' ? 'pro_cancelled' : 'pro_revoked', { account: id, periods: ended });
      return { data: periods };
    });
  }
}
