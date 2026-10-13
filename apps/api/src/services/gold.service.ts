/**
 * Gold investments. Gold is an asset: a purchase paid from a wallet moves
 * money out of the wallet as "gold purchase" — never as an expense — and the
 * gold is valued from the weight-price list (exact weight match only).
 */
import {
  type GoldOverview,
  type GoldPriceUpsert,
  type GoldTransactionCreate,
  type GoldTransactionItem,
  type GoldTransactionUpdate,
  type GoldWeightPriceItem,
  type GoldWeightPriceUpsert,
  Money,
  analyzeGoldPurchase,
  lookupWeightPrice,
  summarizeGoldPortfolio,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/gold.repo';
import { assertNotOnClosedStatement } from './credit-card-guards';
import { requireWallet, requireWalletForEdit } from './guards';

function toItem(row: repo.GoldRow, table: GoldWeightPriceItem[]): GoldTransactionItem {
  const saleValue = lookupWeightPrice(row.karat, row.weightGrams, table);
  return { ...row, ...analyzeGoldPurchase(row, saleValue) };
}

/** The latest 24K price if recorded, otherwise the latest of any karat. */
function currentPrice(latest: Awaited<ReturnType<typeof repo.latestPrices>>): string | null {
  const p = latest.find((x) => x.karat === 24) ?? latest[0];
  return p ? p.buyPricePerGram : null;
}

export async function getOverview(q: Queryable): Promise<GoldOverview> {
  const [rows, table, latestPrices] = await Promise.all([repo.listPurchases(q), repo.listWeightPrices(q), repo.latestPrices(q)]);
  const transactions = rows.map((r) => toItem(r, table));
  return {
    transactions,
    summary: summarizeGoldPortfolio(transactions, currentPrice(latestPrices)),
    latestPrices,
  };
}

async function getItem(q: Queryable, id: number): Promise<GoldTransactionItem> {
  const row = await repo.getPurchase(q, id);
  if (!row) throw new NotFoundError('عملية الذهب غير موجودة');
  return toItem(row, await repo.listWeightPrices(q));
}

export function createPurchase(db: Database, input: GoldTransactionCreate): Promise<GoldTransactionItem> {
  return db.transaction(async (tx) => {
    if (input.walletId) await requireWallet(tx, input.walletId, input.date);
    const id = await repo.insertPurchase(tx, { ...input });
    return getItem(tx, id);
  });
}

export function updatePurchase(db: Database, id: number, patch: GoldTransactionUpdate): Promise<GoldTransactionItem> {
  return db.transaction(async (tx) => {
    const existing = await repo.getPurchase(tx, id, true);
    if (!existing) throw new NotFoundError('عملية الذهب غير موجودة');
    const walletId = patch.walletId === undefined ? existing.walletId : patch.walletId;
    const date = patch.date ?? existing.date;
    // What a card was charged (date, wallet, price) is fixed once a closed statement billed it.
    if (date !== existing.date || walletId !== existing.walletId || (patch.purchasePrice !== undefined && !Money.of(patch.purchasePrice).eq(existing.purchasePrice))) {
      await assertNotOnClosedStatement(tx, 'gold_purchase', id);
    }
    if (walletId) await requireWalletForEdit(tx, walletId, date, walletId !== existing.walletId);
    await repo.updatePurchase(tx, id, { ...patch });
    return getItem(tx, id);
  });
}

export function deletePurchase(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.getPurchase(tx, id, true))) throw new NotFoundError('عملية الذهب غير موجودة');
    await assertNotOnClosedStatement(tx, 'gold_purchase', id);
    await repo.deletePurchase(tx, id);
  });
}

export async function setWeightPrice(db: Database, input: GoldWeightPriceUpsert): Promise<GoldWeightPriceItem[]> {
  await repo.upsertWeightPrice(db, input);
  return repo.listWeightPrices(db);
}

export async function removeWeightPrice(db: Database, id: number): Promise<GoldWeightPriceItem[]> {
  if (!(await repo.deleteWeightPrice(db, id))) throw new NotFoundError('سعر الوزن غير موجود');
  return repo.listWeightPrices(db);
}

export async function setMarketPrice(db: Database, input: GoldPriceUpsert) {
  await repo.upsertPrice(db, input);
  return repo.latestPrices(db);
}

export function listWeightPrices(q: Queryable): Promise<GoldWeightPriceItem[]> {
  return repo.listWeightPrices(q);
}
