import {
  STATUS_CATALOG,
  appTimeZone,
  categoryCreateSchema,
  categoryUpdateSchema,
  idParamSchema,
  incomeSourceCreateSchema,
  incomeSourceUpdateSchema,
  isoDate,
  masterListQuerySchema,
  periodQuerySchema,
  settingsUpdateSchema,
  subcategoryCreateSchema,
  subcategoryUpdateSchema,
  today,
  walletCreateSchema,
  walletOrderSchema,
  walletUpdateSchema,
  instrumentCreateSchema,
  instrumentListQuerySchema,
  instrumentUpdateSchema,
  consolidationConfirmSchema,
  consolidationListQuerySchema,
  consolidationPreviewSchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import { movementsFor } from '../lib/app-compat';
import * as ref from '../repositories/reference.repo';
import * as masterData from '../services/master-data.service';
import * as walletService from '../services/wallet.service';
import * as instruments from '../services/instruments.service';
import * as consolidations from '../services/consolidation.service';
import * as accountSettings from '../services/account-settings.service';
import { enforceLimit } from '../services/billing.service';

const walletListQuery = masterListQuerySchema.extend({ asOf: isoDate.optional() });

export function referenceRoutes(app: FastifyInstance, db: Database, features: { emailAvailable: boolean; aiAvailable?: boolean; pushAvailable?: boolean } = { emailAvailable: false }) {
  /** System configuration the web app loads before rendering (single source: APP_TIMEZONE). */
  app.get('/api/config', async () => ({ data: { timezone: appTimeZone(), currencyCode: 'EGP', locale: 'ar-EG', features: { email: features.emailAvailable, ai: features.aiAvailable ?? false, push: features.pushAvailable ?? false } } }));

  // ---------------------------------------------------------- settings
  app.get('/api/settings', async () => ({ data: await accountSettings.getSettingsView(db) }));
  app.patch('/api/settings', async (req) => ({
    data: await accountSettings.updateSettings(db, validate(settingsUpdateSchema, req.body)),
  }));

  /** Every business status with its label/tone/description, plus live counts. */
  app.get('/api/settings/statuses', async () => ({
    data: { catalog: STATUS_CATALOG, counts: await ref.statusCounts(db) },
  }));

  // ---------------------------------------------------------- expense categories
  app.get('/api/categories', async (req) => {
    const { status } = validate(masterListQuerySchema, req.query);
    return { data: await ref.listCategories(db, status) };
  });
  app.post('/api/categories', async (req, reply) => {
    const category = await masterData.createCategory(db, validate(categoryCreateSchema, req.body));
    return reply.status(201).send({ data: category });
  });
  app.patch('/api/categories/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await masterData.updateCategory(db, id, validate(categoryUpdateSchema, req.body)) };
  });
  app.delete('/api/categories/:id', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    await masterData.deleteCategory(db, id);
    return reply.status(204).send();
  });

  // Subcategories: each answer is the category with all its subcategories.
  app.post('/api/categories/:id/subcategories', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    return reply.status(201).send({ data: await masterData.createSubcategory(db, id, validate(subcategoryCreateSchema, req.body)) });
  });
  app.patch('/api/subcategories/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await masterData.updateSubcategory(db, id, validate(subcategoryUpdateSchema, req.body)) };
  });
  app.delete('/api/subcategories/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await masterData.deleteSubcategory(db, id) };
  });

  // ---------------------------------------------------------- wallets (balances are always derived)
  app.get('/api/wallets', async (req) => {
    const { asOf, status } = validate(walletListQuery, req.query);
    return { data: await walletService.listWalletsWithBalances(db, { asOf, status }) };
  });
  // The account's wallet order (custom order + how the wallets page sorts).
  app.get('/api/wallets/order', async () => ({ data: await walletService.getWalletOrder(db) }));
  app.put('/api/wallets/order', async (req) => ({ data: await walletService.saveWalletOrder(db, validate(walletOrderSchema, req.body)) }));
  // Merging a wallet into an account (P1·S8): a read-only preview, then the confirmation with the preview's hash; undo.
  app.get('/api/wallets/consolidations', async (req) => ({ data: await consolidations.listConsolidations(db, validate(consolidationListQuerySchema, req.query).walletId) }));
  app.post('/api/wallets/consolidations/preview', async (req) => ({ data: await consolidations.previewConsolidation(db, validate(consolidationPreviewSchema, req.body)) }));
  app.post('/api/wallets/consolidations/confirm', async (req, reply) => {
    const merged = await consolidations.confirmConsolidation(db, validate(consolidationConfirmSchema, req.body));
    return reply.status(201).send({ data: merged });
  });
  app.post('/api/wallets/consolidations/:id/undo', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await consolidations.undoConsolidation(db, id) };
  });
  /** Every wallet's balance over the last 30 days (end of each day, today in the app's timezone), for the wallet cards. */
  app.get('/api/wallets/trends', async () => ({ data: await walletService.getWalletTrends(db, today()) }));
  app.get('/api/wallets/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const { asOf } = validate(walletListQuery, req.query);
    return { data: await walletService.getWalletWithBalance(db, id, asOf) };
  });
  /** Monthly statement: carried-forward balance, movements with running balance, closing balance. */
  app.get('/api/wallets/:id/statement', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const data = await walletService.getWalletStatement(db, id, validate(periodQuerySchema, req.query));
    // An installed app from before P1 is sent only the lines it can read; every balance stays the server's own.
    return { data: { ...data, statement: { ...data.statement, entries: movementsFor(req, data.statement.entries) } } };
  });
  app.post('/api/wallets', async (req, reply) => {
    await enforceLimit(db, req.auth!.userId, 'wallets');
    const wallet = await walletService.createWallet(db, validate(walletCreateSchema, req.body));
    return reply.status(201).send({ data: wallet });
  });
  app.patch('/api/wallets/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const patch = validate(walletUpdateSchema, req.body);
    // Bringing an archived wallet back counts like a new one.
    if (patch.status === 'active' && (await db.query(`SELECT 1 FROM wallets WHERE id = $1 AND status = 'archived'`, [id])).rows.length) await enforceLimit(db, req.auth!.userId, 'wallets');
    return { data: await walletService.updateWallet(db, id, patch) };
  });
  app.delete('/api/wallets/:id', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    await walletService.deleteWallet(db, id);
    return reply.status(204).send();
  });

  // ---------------------------------------------------------- payment instruments (no balance of their own: P1·S4)
  app.get('/api/instruments', async (req) => ({ data: await instruments.listInstruments(db, validate(instrumentListQuerySchema, req.query)) }));
  app.get('/api/instruments/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await instruments.getInstrument(db, id) };
  });
  app.post('/api/instruments', async (req, reply) => {
    const instrument = await instruments.createInstrument(db, validate(instrumentCreateSchema, req.body));
    return reply.status(201).send({ data: instrument });
  });
  /** Edit, change status or relink to another wallet (records already made keep their own wallet). */
  app.patch('/api/instruments/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await instruments.updateInstrument(db, id, validate(instrumentUpdateSchema, req.body)) };
  });
  /** Deletes an unused instrument; one records were made with is archived instead (its history stays). */
  app.delete('/api/instruments/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await instruments.removeInstrument(db, id) };
  });

  // ---------------------------------------------------------- income sources
  app.get('/api/income-sources', async (req) => {
    const { status } = validate(masterListQuerySchema, req.query);
    return { data: await ref.listIncomeSources(db, status) };
  });
  app.post('/api/income-sources', async (req, reply) => {
    const source = await masterData.createIncomeSource(db, validate(incomeSourceCreateSchema, req.body));
    return reply.status(201).send({ data: source });
  });
  app.patch('/api/income-sources/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await masterData.updateIncomeSource(db, id, validate(incomeSourceUpdateSchema, req.body)) };
  });
  app.delete('/api/income-sources/:id', async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    await masterData.deleteIncomeSource(db, id);
    return reply.status(204).send();
  });
}
