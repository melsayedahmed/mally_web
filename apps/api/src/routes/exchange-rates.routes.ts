import { conversionSettingsSchema, exchangeRateCreateSchema, exchangeRateUpdateSchema, idParamSchema, walletCurrencies } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as currency from '../services/currency.service';

/**
 * Currencies and exchange rates (Settings → Exchange rates): the rates the
 * user enters — there is no provider — kept as a history; each wallet's and
 * card's own conversion settings; transfers between currencies use the
 * chosen rate (else the wallet's own, else the saved one in effect), and
 * consolidated reports one only when it is chosen.
 */
export function exchangeRateRoutes(app: FastifyInstance, db: Database) {
  /** The account's currency, the currencies its wallets and cards may use, and those in use. */
  app.get('/api/currencies', async () => {
    const [account, inUse] = await Promise.all([currency.accountCurrency(db), currency.currenciesInUse(db)]);
    return { data: { account, available: walletCurrencies(account), inUse } };
  });

  /** Every saved rate, newest effective date first within each pair. */
  app.get('/api/exchange-rates', async () => ({ data: await currency.listRates(db, { recentAuto: true }) }));
  app.post('/api/exchange-rates', async (req, reply) => {
    return reply.status(201).send({ data: await currency.createRate(db, validate(exchangeRateCreateSchema, req.body)) });
  });
  /** Correct a saved rate; transfers that applied it keep the rate they recorded. */
  app.patch('/api/exchange-rates/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await currency.updateRate(db, id, validate(exchangeRateUpdateSchema, req.body)) };
  });
  /** Every wallet's and card's own conversion settings (rates and fee; a card's are on its wallet). */
  app.get('/api/conversion-settings', async () => ({ data: await currency.listConversionSettings(db) }));
  /** Replace one wallet's (or card's wallet's) settings; recorded transfers keep what they applied. */
  app.put('/api/wallets/:id/conversion-settings', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await currency.replaceConversionSettings(db, id, validate(conversionSettingsSchema, req.body)) };
  });
  /** Only a rate no transfer applied (one in use stays in the history). */
  app.delete('/api/exchange-rates/:id', async (req, reply) => {
    await currency.deleteRate(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
}
