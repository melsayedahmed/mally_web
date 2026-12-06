import { pushSubscriptionSchema, pushUnsubscribeSchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { clientContext } from '../lib/device';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import type { FcmConfig } from '../lib/fcm';
import type { VapidConfig } from '../lib/web-push';
import * as mobile from '../services/mobile-push.service';
import * as push from '../services/push.service';

/** Device notifications: this account's subscriptions (request scope) and a test send. */
export function pushRoutes(app: FastifyInstance, tenantDb: Database, rootDb: Database, vapid: VapidConfig | null, fcm: FcmConfig | null = null) {
  app.get('/api/push/config', async () => ({ data: await push.getPushConfig(tenantDb, vapid) }));
  app.post('/api/push/subscriptions', { config: { rateLimit: 'sessions' } }, async (req) => ({
    data: await push.subscribe(tenantDb, vapid, validate(pushSubscriptionSchema, req.body), clientContext(req).device),
  }));
  /** Turn notifications off for one device (also sent before signing out on a shared device). */
  app.delete('/api/push/subscriptions', async (req) => ({
    data: await push.unsubscribe(tenantDb, vapid, validate(pushUnsubscribeSchema, req.body).endpoint),
  }));
  app.post('/api/push/test', { config: { tenant: false, rateLimit: 'sessions' } }, async (req) => {
    if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
    return { data: await push.sendTest(rootDb, vapid, req.auth.userId) };
  });

  // The Android app (Firebase Cloud Messaging): register / remove this phone, and a test.
  app.get('/api/push/mobile', async () => ({ data: await mobile.mobileConfig(tenantDb, fcm) }));
  app.post('/api/push/mobile', { config: { tenant: false, rateLimit: 'sessions' } }, async (req) => {
    if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
    return { data: await mobile.registerDevice(rootDb, fcm, req.auth.userId, validate(mobile.mobileDeviceSchema, req.body), clientContext(req).device) };
  });
  app.delete('/api/push/mobile', async (req) => ({
    data: await mobile.removeDevice(tenantDb, fcm, validate(mobile.mobileDeviceRemoveSchema, req.body).token),
  }));
  app.post('/api/push/mobile/test', { config: { tenant: false, rateLimit: 'sessions' } }, async (req) => {
    if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
    return { data: await mobile.testDevices(rootDb, fcm, req.auth.userId) };
  });
}
