/**
 * Gold investments. Gold is an asset: a purchase paid from a wallet moves
 * money out of the wallet as "gold purchase" — never as an expense.
 *
 * The calculator (حاسبة الذهب) is the workbook's calculator sheet: each row is
 * a weight with commission and cash back per gram; its buy price
 * R = (L2 + commission) × weight and sell price S = (L3 + cash back) × weight
 * come from the latest 24K «سعر الذهب اليوم» (L2 buy, L3 sell per gram).
 *
 * A purchase's sale value (goldPurchaseSaleValue): S of the calculator row
 * with exactly its weight (24K), else the weight-price list (karat + exact
 * weight), else none. Valuation never changes a recorded purchase: its
 * weight, cost and date are what was paid.
 */
import {
  FinancialRuleError,
  type GoldCalculatorRowInput,
  type GoldCalculatorRowUpdate,
  type GoldCalculatorView,
  type GoldOverview,
  type GoldPrice,
  type GoldPriceUpsert,
  type GoldTransactionCreate,
  type GoldTransactionItem,
  type GoldTransactionUpdate,
  type GoldWeightPriceItem,
  type GoldWeightPriceUpsert,
  Money,
  analyzeGoldPurchase,
  calculatorRowTotals,
  goldPurchaseSaleValue,
  summarizeGoldPortfolio,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/gold.repo';
import { assertNotOnClosedStatement } from './credit-card-guards';
import { requireWallet, requireWalletForEdit } from './guards';

/** L2 / L3: the latest 24K price (the calculator works in 24K). */
const calculatorPrices = (latest: GoldPrice[]): GoldCalculatorView['prices'] => {
  const p = latest.find((x) => x.karat === 24);
  return p ? { date: p.date, buyPricePerGram: p.buyPricePerGram, sellPricePerGram: p.sellPricePerGram } : null;
};

/** Everything a purchase's sale value depends on, read once. */
async function valuationSources(q: Queryable) {
  const [calculator, weightPrices, latestPrices] = await Promise.all([repo.listCalculatorRows(q), repo.listWeightPrices(q), repo.latestPrices(q)]);
  return { calculator, weightPrices, latestPrices, prices: calculatorPrices(latestPrices) };
}

function toItem(row: repo.GoldRow, sources: Awaited<ReturnType<typeof valuationSources>>): GoldTransactionItem {
  const { saleValue, valueSource } = goldPurchaseSaleValue(row, sources);
  return { ...row, ...analyzeGoldPurchase(row, saleValue), valueSource };
}

/** The latest 24K price if recorded, otherwise the latest of any karat. */
function currentPrice(latest: GoldPrice[]): string | null {
  const p = latest.find((x) => x.karat === 24) ?? latest[0];
  return p ? p.buyPricePerGram : null;
}

export async function getOverview(q: Queryable): Promise<GoldOverview> {
  const [rows, sources] = await Promise.all([repo.listPurchases(q), valuationSources(q)]);
  const transactions = rows.map((r) => toItem(r, sources));
  return {
    transactions,
    summary: summarizeGoldPortfolio(transactions, currentPrice(sources.latestPrices)),
    latestPrices: sources.latestPrices,
  };
}

async function getItem(q: Queryable, id: number): Promise<GoldTransactionItem> {
  const row = await repo.getPurchase(q, id);
  if (!row) throw new NotFoundError('عملية الذهب غير موجودة');
  return toItem(row, await valuationSources(q));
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

// ---------------------------------------------------------------- calculator table (حاسبة الذهب)

const ROW_NOT_FOUND = 'صف الحاسبة غير موجود';

async function assertWeightFree(q: Queryable, weightGrams: string, exceptId: number | null): Promise<void> {
  if (await repo.calculatorWeightTaken(q, weightGrams, exceptId)) {
    throw new FinancialRuleError('INVALID_INPUT', `يوجد صف بوزن ${weightGrams} جرام بالفعل — عدّله بدلاً من إضافة صف جديد`, { field: 'weightGrams' });
  }
}

/** L2 / L3 and every row with R and S calculated from them. */
async function calculatorView(q: Queryable): Promise<GoldCalculatorView> {
  const [rows, latest] = await Promise.all([repo.listCalculatorRows(q), repo.latestPrices(q)]);
  const prices = calculatorPrices(latest);
  return { prices, rows: rows.map((r) => ({ ...r, ...calculatorRowTotals(r, prices) })) };
}

/** The account's calculator (the starting rows are added the first time, once). */
export function getCalculator(db: Database): Promise<GoldCalculatorView> {
  return db.transaction(async (tx) => {
    await repo.seedCalculator(tx);
    return calculatorView(tx);
  });
}

export function createCalculatorRow(db: Database, input: GoldCalculatorRowInput): Promise<GoldCalculatorView> {
  return db.transaction(async (tx) => {
    await repo.seedCalculator(tx);
    await assertWeightFree(tx, input.weightGrams, null);
    await repo.insertCalculatorRow(tx, input);
    return calculatorView(tx);
  });
}

export function updateCalculatorRow(db: Database, id: number, patch: GoldCalculatorRowUpdate): Promise<GoldCalculatorView> {
  return db.transaction(async (tx) => {
    const row = await repo.getCalculatorRow(tx, id);
    if (!row) throw new NotFoundError(ROW_NOT_FOUND);
    const next = {
      weightGrams: patch.weightGrams ?? row.weightGrams,
      commissionPerGram: patch.commissionPerGram ?? row.commissionPerGram,
      cashbackPerGram: patch.cashbackPerGram ?? row.cashbackPerGram,
    };
    await assertWeightFree(tx, next.weightGrams, id);
    await repo.updateCalculatorRow(tx, id, next);
    return calculatorView(tx);
  });
}

export function deleteCalculatorRow(db: Database, id: number): Promise<GoldCalculatorView> {
  return db.transaction(async (tx) => {
    if (!(await repo.deleteCalculatorRow(tx, id))) throw new NotFoundError(ROW_NOT_FOUND);
    return calculatorView(tx);
  });
}
