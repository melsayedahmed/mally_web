/**
 * Onboarding wizard API — the signed-in account only (the user id comes from
 * the session). Account-level routes: they read/write the users row; the
 * starting-balance records are created under the user's row-level security.
 */
import { initialPositionSchema, onboardingProgressSchema } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from '../db/client';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import * as onboarding from '../services/onboarding.service';

const ACCOUNT = { config: { tenant: false } } as const;

function userId(req: FastifyRequest): number {
  if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return req.auth.userId;
}

export function onboardingRoutes(app: FastifyInstance, db: Database) {
  app.get('/api/onboarding', ACCOUNT, async (req) => ({ data: await onboarding.getState(db, userId(req)) }));

  app.put('/api/onboarding', ACCOUNT, async (req) => ({
    data: await onboarding.saveProgress(db, userId(req), validate(onboardingProgressSchema, req.body)),
  }));

  app.post('/api/onboarding/initial-position', ACCOUNT, async (req) => ({
    data: await onboarding.saveInitialPosition(db, userId(req), validate(initialPositionSchema, req.body)),
  }));

  app.post('/api/onboarding/complete', ACCOUNT, async (req) => ({ data: await onboarding.complete(db, userId(req)) }));
}
