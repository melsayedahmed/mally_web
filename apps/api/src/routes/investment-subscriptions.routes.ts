import {
  allocationDeliverySchema,
  allocationFinalSchema,
  allocationLinkSchema,
  allocationResultSchema,
  applicationReasonSchema,
  applicationReviewSchema,
  applicationSchema,
  applicationsQuerySchema,
  applicationSubmitSchema,
  applicationUpdateSchema,
  eligibilityConfirmSchema,
  idParamSchema,
  offeringEntitlementSchema,
  offeringPhaseSchema,
  offeringSchema,
  offeringsQuerySchema,
  rightsAdjustmentSchema,
  rightsExpirySchema,
  rightsMovementVoidSchema,
  rightsSaleSchema,
  rightsTermsSchema,
  subscriptionChargeSchema,
  subscriptionPaymentSchema,
  subscriptionRefundSchema,
  today,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as rights from '../services/investment-rights.service';
import * as subs from '../services/investment-subscriptions.service';
import { recordInteraction } from '../services/stock-rewards.service';

/**
 * IPOs, offerings, rights issues and subscription applications. Signed-in
 * only, in the user's Row Level Security scope: another account's offering,
 * application, allocation or rights id is simply not found (administrators
 * get no special access here). Nothing is sent to a broker or the exchange;
 * money moves only inside the user's records, when they confirm it. Writes
 * answer with the fresh detail.
 */
export function investmentSubscriptionRoutes(app: FastifyInstance, db: Database) {
  const application = (id: number) => subs.applicationDetail(db, id, today());
  const offering = (id: number) => subs.offeringDetail(db, id, today());
  const position = (id: number) => rights.rightsDetail(db, id, today());
  const txParam = z.object({ id: z.coerce.number().int().positive(), transactionId: z.coerce.number().int().positive() });

  // ------------------------------------------------------------ overview and ledger
  app.get('/api/investments/subscriptions/overview', async (req) => ({ data: await subs.overview(db, today(), validate(applicationsQuerySchema, req.query)) }));
  app.get('/api/investments/subscriptions/cash', async () => ({ data: await subs.cashLedger(db) }));

  // ------------------------------------------------------------ offerings
  app.get('/api/investments/offerings', async (req) => ({ data: await subs.listOpportunities(db, today(), validate(offeringsQuerySchema, req.query)) }));
  app.get('/api/investments/offerings/catalog/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const data = await subs.catalogOffering(db, id, today());
    // Reviewing an official announcement (the calendar entry has its source).
    if (data.offering.prospectusUrl) await recordInteraction(db, 'offering_review', `c${id}`);
    return { data };
  });
  app.post('/api/investments/offerings/catalog/:id/follow', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const r = await subs.followCatalog(db, id);
    return reply.status(r.created ? 201 : 200).send({ data: { offeringId: r.id, created: r.created, offering: await offering(r.id) } });
  });
  app.post('/api/investments/offerings', async (req, reply) => {
    const r = await subs.createOffering(db, validate(offeringSchema, req.body));
    return reply.status(r.created ? 201 : 200).send({ data: { offeringId: r.id, created: r.created, offering: await offering(r.id) } });
  });
  app.get('/api/investments/offerings/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const data = await offering(id);
    if (data.offering.prospectusUrl) await recordInteraction(db, 'offering_review', id);
    return { data };
  });
  app.put('/api/investments/offerings/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.updateOffering(db, id, validate(offeringSchema, req.body));
    return { data: await offering(id) };
  });
  app.post('/api/investments/offerings/:id/phase', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const v = validate(offeringPhaseSchema, req.body);
    await subs.setOfferingPhase(db, id, v.phase, v.reason);
    return { data: await offering(id) };
  });
  app.post('/api/investments/offerings/:id/sync', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.syncFromCatalog(db, id);
    return { data: await offering(id) };
  });
  app.delete('/api/investments/offerings/:id', async (req, reply) => {
    await subs.deleteOffering(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  app.post('/api/investments/offerings/:id/entitlement', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const actionId = await subs.recordEntitlement(db, id, validate(offeringEntitlementSchema, req.body), today());
    return reply.status(201).send({ data: { actionId, rights: await position(actionId) } });
  });

  // ------------------------------------------------------------ applications
  const apps = '/api/investments/subscriptions/applications';
  app.get(apps, async (req) => ({ data: await subs.listApplications(db, today(), validate(applicationsQuerySchema, req.query)) }));
  app.post(apps, async (req, reply) => {
    const r = await subs.createApplication(db, validate(applicationSchema, req.body), today());
    return reply.status(r.created ? 201 : 200).send({ data: { applicationId: r.id, created: r.created, application: await application(r.id) } });
  });
  app.get(`${apps}/:id`, async (req) => ({ data: await application(validate(idParamSchema, req.params).id) }));
  app.put(`${apps}/:id`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.updateApplication(db, id, validate(applicationUpdateSchema, req.body), today());
    return { data: await application(id) };
  });
  app.delete(`${apps}/:id`, async (req, reply) => {
    await subs.deleteApplication(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  app.post(`${apps}/:id/submit`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.submitApplication(db, id, validate(applicationSubmitSchema, req.body ?? {}).referenceNumber, today());
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/cancel`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.cancelApplication(db, id, validate(applicationReasonSchema, req.body).reason);
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/reject`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.rejectApplication(db, id, validate(applicationReasonSchema, req.body).reason);
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/payments`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.recordPayment(db, id, validate(subscriptionPaymentSchema, req.body), today());
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/refunds`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.recordRefund(db, id, validate(subscriptionRefundSchema, req.body), today());
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/charges`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.recordCharge(db, id, validate(subscriptionChargeSchema, req.body), today());
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/cash/:transactionId/undo`, async (req) => {
    const { id, transactionId } = validate(txParam, req.params);
    await subs.undoCash(db, id, transactionId, validate(applicationReasonSchema, req.body).reason);
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/allocations`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.recordAllocation(db, id, validate(allocationResultSchema, req.body), today());
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/allocation-final`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.finalizeAllocation(db, id, validate(allocationFinalSchema, req.body), today());
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/allocation-final/undo`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.reopenAllocation(db, id);
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/complete`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.completeApplication(db, id);
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/reopen`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.reopenApplication(db, id);
    return { data: await application(id) };
  });
  app.post(`${apps}/:id/review`, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.reviewApplication(db, id, validate(applicationReviewSchema, req.body).review);
    return { data: await application(id) };
  });

  // ------------------------------------------------------------ allocation results
  const allocations = '/api/investments/subscriptions/allocations';
  app.post(`${allocations}/:id/deliver`, async (req) => {
    const appId = await subs.deliverAllocation(db, validate(idParamSchema, req.params).id, validate(allocationDeliverySchema, req.body), today());
    return { data: await application(appId) };
  });
  app.post(`${allocations}/:id/link`, async (req) => {
    const appId = await subs.linkAllocation(db, validate(idParamSchema, req.params).id, validate(allocationLinkSchema, req.body).transactionId);
    return { data: await application(appId) };
  });
  app.post(`${allocations}/:id/undo-delivery`, async (req) => {
    const appId = await subs.undoDelivery(db, validate(idParamSchema, req.params).id, validate(applicationReasonSchema, req.body).reason);
    return { data: await application(appId) };
  });
  app.post(`${allocations}/:id/void`, async (req) => {
    const appId = await subs.voidAllocation(db, validate(idParamSchema, req.params).id, validate(applicationReasonSchema, req.body).reason);
    return { data: await application(appId) };
  });

  // ------------------------------------------------------------ rights positions
  app.get('/api/investments/rights', async () => ({ data: await rights.listRights(db, today()) }));
  app.get('/api/investments/rights/:id', async (req) => ({ data: await position(validate(idParamSchema, req.params).id) }));
  app.post('/api/investments/rights/:id/sell', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await rights.sellRights(db, id, validate(rightsSaleSchema, req.body), today());
    return { data: await position(id) };
  });
  app.post('/api/investments/rights/:id/expire', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await rights.expireRights(db, id, validate(rightsExpirySchema, req.body), today());
    return { data: await position(id) };
  });
  app.post('/api/investments/rights/:id/adjust', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await rights.adjustRights(db, id, validate(rightsAdjustmentSchema, req.body), today());
    return { data: await position(id) };
  });
  app.put('/api/investments/rights/:id/terms', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await rights.setRightsTerms(db, id, validate(rightsTermsSchema, req.body));
    return { data: await position(id) };
  });
  app.post('/api/investments/rights/:id/eligibility', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    await subs.confirmEligibility(db, id, validate(eligibilityConfirmSchema, req.body).eligibleQuantity, today());
    return { data: await position(id) };
  });
  app.post('/api/investments/rights/movements/:id/void', async (req) => {
    const actionId = await rights.voidMovement(db, validate(idParamSchema, req.params).id, validate(rightsMovementVoidSchema, req.body).reason);
    return { data: await position(actionId) };
  });
}
