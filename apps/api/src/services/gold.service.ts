/**
 * Gold investments. Gold is an asset: a purchase paid from a wallet moves
 * money out of the wallet as "gold purchase", a sale paid into one moves its
 * net proceeds in as "gold sale" — never an expense or income. The gold row
 * is itself the wallet movement (the wallet_movements view reads it), so a
 * record and its wallet effect are one row: saved, changed and deleted
 * together, and counted once.
 *
 * The calculator (حاسبة الذهب) is the workbook's calculator sheet: each row is
 * a weight with commission and cash back per gram; its buy price
 * R = (L2 + commission) × weight and sell price S = (L3 + cash back) × weight
 * come from the latest 24K «سعر الذهب اليوم» (L2 buy, L3 sell per gram).
 *
 * A purchase is a piece. A sale names the piece it comes from; its cost is
 * the piece's cost × weight sold ÷ the piece's weight, and realized profit =
 * net proceeds − that cost (engine/gold-sales.ts). What remains of a piece is
 * valued like any piece (goldPurchaseSaleValue by its remaining weight: S of
 * the calculator row with exactly that weight (24K), else the weight-price
 * list, else none) at its remaining cost. Valuation never changes a recorded
 * purchase or sale.
 *
 * Silver (الفضة) is the same ledger with metal = 'silver': purchases, sales
 * per piece and wallet effects work alike, but its purity is a fineness (999,
 * 925, …), its prices are its own, and a piece is valued at its weight × the
 * latest sell price of exactly its fineness (silverPieceSaleValue) — never
 * from a gold price, the calculator or the weight list. Every read is of one
 * metal, so gold and silver figures are never mixed or counted twice.
 */
import {
  FinancialRuleError,
  DEFAULT_PURITY,
  GOLD_KARATS,
  type GoldKarat,
  METAL_PURITIES,
  type Metal,
  type MetalPurity,
  isPurityOf,
  silverPieceSaleValue,
  type GoldPriceHistory,
  type GoldPriceUpdate,
  type GoldCalculatorRowInput,
  type GoldCalculatorRowUpdate,
  type GoldCalculatorView,
  type GoldOverview,
  type GoldPiecePosition,
  type GoldPrice,
  type GoldPriceUpsert,
  type GoldReport,
  type GoldReportQuery,
  type GoldReportRow,
  type GoldSaleCreate,
  type GoldSaleItem,
  type GoldSaleOutcome,
  type GoldSaleUpdate,
  type GoldTransactionCreate,
  type GoldTransactionItem,
  type GoldTransactionUpdate,
  type GoldWeightPriceItem,
  type GoldWeightPriceUpsert,
  FinanceDecimal,
  Money,
  allocateGoldSales,
  analyzeGoldPurchase,
  buildGoldReport,
  calculatorRowTotals,
  goldPieceAvailableGrams,
  goldPurchaseSaleValue,
  summarizeGoldPortfolio,
  summarizeGoldSales,
  exactDecimal,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { awardWithSave } from '../gamification/engine';
import * as repo from '../repositories/gold.repo';
import { assertNotOnClosedStatement } from './credit-card-guards';
import { requireWallet, requireWalletForEdit } from './guards';
import { assertWalletCovers } from './wallet.service';
import { requestDisplay } from '../lib/display';

const PURCHASE_NOT_FOUND = 'عملية الذهب غير موجودة';
const SALE_NOT_FOUND = 'عملية بيع الذهب غير موجودة';

/** L2 / L3: a karat's latest price (each karat's rows work from its own; 24 before karats). */
const calculatorPrices = (latest: GoldPrice[], karat: GoldKarat = 24): GoldCalculatorView['prices'] => {
  const p = latest.find((x) => x.metal !== 'silver' && x.karat === karat);
  return p ? { date: p.date, buyPricePerGram: p.buyPricePerGram, sellPricePerGram: p.sellPricePerGram } : null;
};
const pricesByKarat = (latest: GoldPrice[]) => Object.fromEntries(GOLD_KARATS.map((k) => [k, calculatorPrices(latest, k)])) as Record<GoldKarat, GoldCalculatorView['prices']>;

/** Everything a piece's sale value depends on, read once: gold's calculator and weight list, or only silver's own prices. */
async function valuationSources(q: Queryable, metal: Metal) {
  await repo.syncAutoPrices(q);
  if (metal === 'silver') return { calculator: [], weightPrices: [], latestPrices: await repo.latestPrices(q, 'silver'), prices: null };
  const [calculator, weightPrices, latestPrices] = await Promise.all([repo.listCalculatorRows(q), repo.listWeightPrices(q), repo.latestPrices(q, 'gold')]);
  return { calculator, weightPrices, latestPrices, prices: calculatorPrices(latestPrices), pricesByKarat: pricesByKarat(latestPrices) };
}
type Sources = Awaited<ReturnType<typeof valuationSources>>;

const toSaleRecord = (s: repo.GoldSaleRow) => ({
  id: s.id,
  date: s.date,
  karat: s.karat,
  weightGrams: s.weightGrams,
  sourcePurchaseId: s.sourcePurchaseId,
  netProceeds: s.purchasePrice,
  saleFees: s.saleFees,
});

/** A piece as made (price per gram, commission) and as held now (what remains, its value and unrealized profit). */
function toItem(row: repo.GoldRow, position: GoldPiecePosition, sources: Sources): GoldTransactionItem {
  const made = analyzeGoldPurchase(row, null);
  if (new FinanceDecimal(position.remainingGrams).isZero()) {
    return { ...row, ...made, ...position, saleValue: null, profit: null, profitPercent: null, valueSource: null };
  }
  const { saleValue, valueSource } =
    row.metal === 'silver'
      ? silverPieceSaleValue({ karat: row.karat, weightGrams: position.remainingGrams }, sources.latestPrices)
      : goldPurchaseSaleValue({ karat: row.karat as GoldKarat, weightGrams: position.remainingGrams }, sources);
  const held = analyzeGoldPurchase({ weightGrams: position.remainingGrams, purchasePrice: position.remainingCost, goldPricePerGram: null }, saleValue);
  return { ...row, ...made, ...position, saleValue: held.saleValue, profit: held.profit, profitPercent: held.profitPercent, valueSource };
}

function toSaleItem(row: repo.GoldSaleRow, outcome: GoldSaleOutcome): GoldSaleItem {
  return {
    id: row.id,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    date: row.date,
    metal: row.metal,
    karat: row.karat,
    weightGrams: row.weightGrams,
    sourcePurchaseId: row.sourcePurchaseId,
    source:
      row.sourcePurchaseId !== null && row.sourceDate !== null
        ? { date: row.sourceDate, weightGrams: row.sourceWeightGrams!, purchasePrice: row.sourcePurchasePrice!, description: row.sourceDescription }
        : null,
    walletId: row.walletId,
    walletName: row.walletName,
    description: row.description,
    notes: row.notes,
    ...outcome,
  };
}

/** The latest price of the reference purity (24K gold, 999 silver) if recorded, otherwise of any karat of the metal. */
function currentPrice(latest: GoldPrice[], metal: Metal): string | null {
  const p = latest.find((x) => x.karat === DEFAULT_PURITY[metal]) ?? latest[0];
  return p ? p.buyPricePerGram : null;
}

/** One metal's pieces, sales and their allocation, read and computed once (one account's gold or silver is small). */
async function ledger(q: Queryable, metal: Metal) {
  const [purchases, sales, sources] = await Promise.all([repo.listPurchases(q, metal), repo.listSales(q, metal), valuationSources(q, metal)]);
  const allocation = allocateGoldSales(purchases, sales.map(toSaleRecord));
  const transactions = purchases.map((r) => toItem(r, allocation.positions.get(r.id)!, sources));
  const saleItems = sales.map((r) => toSaleItem(r, allocation.outcomes.get(r.id)!));
  return { transactions, sales: saleItems, sources };
}

/** One metal's overview (gold unless asked): every screen reads gold and silver apart, so nothing is counted twice. */
export async function getOverview(q: Queryable, metal: Metal = 'gold'): Promise<GoldOverview> {
  const { transactions, sales, sources } = await ledger(q, metal);
  // The gold held now: what remains of each piece, at its remaining cost.
  const held = transactions
    .filter((t) => !new FinanceDecimal(t.remainingGrams).isZero())
    .map((t) => ({ weightGrams: t.remainingGrams, purchasePrice: t.remainingCost, goldPricePerGram: null, saleValue: t.saleValue }));
  return {
    metal,
    transactions,
    summary: summarizeGoldPortfolio(held, currentPrice(sources.latestPrices, metal)),
    sales,
    realized: summarizeGoldSales(sales),
    latestPrices: sources.latestPrices,
  };
}

async function getItem(q: Queryable, id: number): Promise<GoldTransactionItem> {
  const row = await repo.getPurchase(q, id);
  const item = row && (await ledger(q, row.metal)).transactions.find((t) => t.id === id);
  if (!item) throw new NotFoundError(PURCHASE_NOT_FOUND);
  return item;
}

async function getSaleItem(q: Queryable, id: number): Promise<GoldSaleItem> {
  const row = await repo.getSale(q, id);
  const item = row && (await ledger(q, row.metal)).sales.find((s) => s.id === id);
  if (!item) throw new NotFoundError(SALE_NOT_FOUND);
  return item;
}

const differentRequest = () => new FinancialRuleError('DUPLICATE', 'رقم الطلب مستخدم لعملية أخرى؛ أعد فتح النموذج وحاول مرة أخرى', { field: 'requestId' });

// ---------------------------------------------------------------- purchases

/**
 * Record a purchase. With a wallet, the price must be in it (a card spends its
 * credit line instead); `history` (imports, onboarding) records what already
 * happened without that check. A retried request returns the first purchase.
 */
export function createPurchase(db: Database, input: GoldTransactionCreate, { history = false }: { history?: boolean } = {}): Promise<GoldTransactionItem> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findByRequestId(tx, input.requestId);
      if (existing) {
        if (existing.type !== 'buy') throw differentRequest();
        return getItem(tx, existing.id);
      }
    }
    if (input.walletId) {
      const wallet = await requireWallet(tx, input.walletId, input.date);
      if (!history) await assertWalletCovers(tx, wallet, input.purchasePrice, input.metal === 'silver' ? 'شراء فضة' : 'شراء ذهب');
    }
    const { id, type } = await repo.insertOnce(tx, 'buy', { ...input });
    if (type !== 'buy') throw differentRequest();
    return getItem(tx, id);
  });
}

export function updatePurchase(db: Database, id: number, patch: GoldTransactionUpdate): Promise<GoldTransactionItem> {
  return db.transaction(async (tx) => {
    const existing = await repo.getPurchase(tx, id, true);
    if (!existing) throw new NotFoundError(PURCHASE_NOT_FOUND);
    const walletId = patch.walletId === undefined ? existing.walletId : patch.walletId;
    const date = patch.date ?? existing.date;
    const price = patch.purchasePrice ?? existing.purchasePrice;
    // A piece stays the metal it was bought as: gold takes a karat, silver a fineness.
    if (patch.karat !== undefined && !isPurityOf(existing.metal, patch.karat)) {
      throw new FinancialRuleError('INVALID_INPUT', existing.metal === 'silver' ? 'اختر عيار فضة (999، 925، 900، 800)' : 'اختر عيار ذهب (18، 21، 22، 24)', { field: 'karat' });
    }

    // A piece that was (partly) sold keeps its karat, its weight covers its sales, and it predates them.
    const sales = await repo.salesOf(tx, id);
    if (sales.length) {
      if (patch.karat !== undefined && patch.karat !== existing.karat) {
        throw new FinancialRuleError('INVALID_STATE', 'بِيع جزء من هذه القطعة؛ لا يتغير عيارها', { field: 'karat' });
      }
      const sold = sales.reduce((acc, s) => acc.plus(s.weightGrams), new FinanceDecimal(0));
      if (patch.weightGrams !== undefined && new FinanceDecimal(patch.weightGrams).lessThan(sold)) {
        throw new FinancialRuleError('INSUFFICIENT_GOLD', `بِيع ${exactDecimal(sold.toFixed(3))} جم من هذه القطعة؛ لا يقل وزنها عن ذلك`, { field: 'weightGrams' });
      }
      const firstSale = sales.map((s) => s.date).sort()[0]!;
      if (date > firstSale) {
        throw new FinancialRuleError('INVALID_INPUT', `أول بيع من هذه القطعة بتاريخ ${firstSale}؛ لا يكون تاريخ شرائها بعده`, { field: 'date' });
      }
    }

    // What a card was charged (date, wallet, price) is fixed once a closed statement billed it.
    if (date !== existing.date || walletId !== existing.walletId || !Money.of(price).eq(existing.purchasePrice)) {
      await assertNotOnClosedStatement(tx, 'gold_purchase', id);
    }
    if (walletId) {
      const changed = walletId !== existing.walletId;
      const wallet = await requireWalletForEdit(tx, walletId, date, changed);
      // A new wallet must hold the price; the same wallet only what the price grew by.
      if (changed || Money.of(price).gt(existing.purchasePrice)) {
        await assertWalletCovers(tx, wallet, price, existing.metal === 'silver' ? 'شراء فضة' : 'شراء ذهب', changed ? '0' : existing.purchasePrice);
      }
    }
    await repo.updateRow(tx, id, { ...patch });
    return getItem(tx, id);
  });
}

export function deletePurchase(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.getPurchase(tx, id, true))) throw new NotFoundError(PURCHASE_NOT_FOUND);
    const sales = await repo.salesOf(tx, id);
    if (sales.length) {
      throw new FinancialRuleError('IN_USE', `لهذه القطعة ${sales.length === 1 ? 'عملية بيع' : `${sales.length} عمليات بيع`}؛ احذف البيع أولاً ثم الشراء`);
    }
    await assertNotOnClosedStatement(tx, 'gold_purchase', id);
    await repo.deleteRow(tx, id);
  });
}

// ---------------------------------------------------------------- sales

/** The piece a sale comes from, locked: concurrent sales of one piece are checked one after the other. */
async function requirePiece(q: Queryable, id: number) {
  const piece = await repo.getPurchase(q, id, true);
  if (!piece) throw new FinancialRuleError('INVALID_REFERENCE', 'قطعة الذهب المحددة غير موجودة', { field: 'sourcePurchaseId' });
  return piece;
}

async function assertSaleFits(q: Queryable, piece: repo.GoldRow, sale: { id: number | null; date: string; weightGrams: string }) {
  if (sale.date < piece.date) {
    throw new FinancialRuleError('INVALID_INPUT', `تاريخ البيع قبل شراء القطعة (${piece.date})`, { field: 'date' });
  }
  const others = (await repo.salesOf(q, piece.id)).map((s) => ({ ...s, sourcePurchaseId: piece.id }));
  const available = goldPieceAvailableGrams(piece, others, sale.id);
  if (new FinanceDecimal(sale.weightGrams).greaterThan(available)) {
    throw new FinancialRuleError(
      'INSUFFICIENT_GOLD',
      new FinanceDecimal(available).isZero()
        ? 'هذه القطعة بِيعت بالكامل'
        : `المتاح للبيع من هذه القطعة ${exactDecimal(available)} جم فقط (من ${exactDecimal(piece.weightGrams)} جم)`,
      { field: 'weightGrams', available },
    );
  }
}

/**
 * Record a sale from one piece. Its net proceeds (gross − fees) go into the
 * chosen wallet as "gold sale", or nowhere when no wallet is chosen. A retried
 * request returns the first sale.
 */
export function createSale(db: Database, input: GoldSaleCreate): Promise<GoldSaleItem> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findByRequestId(tx, input.requestId);
      if (existing) {
        if (existing.type !== 'sell') throw differentRequest();
        return getSaleItem(tx, existing.id);
      }
    }
    const piece = await requirePiece(tx, input.sourcePurchaseId);
    await assertSaleFits(tx, piece, { id: null, date: input.date, weightGrams: input.weightGrams });
    if (input.walletId) await requireWallet(tx, input.walletId, input.date);
    const { id, type } = await repo.insertOnce(tx, 'sell', {
      date: input.date,
      // A sale is of its piece's metal and purity.
      metal: piece.metal,
      karat: piece.karat,
      weightGrams: input.weightGrams,
      purchasePrice: Money.of(input.grossProceeds).minus(input.saleFees).toString(),
      saleFees: Money.of(input.saleFees).toString(),
      sourcePurchaseId: piece.id,
      walletId: input.walletId ?? null,
      description: input.description,
      notes: input.notes,
      requestId: input.requestId,
    });
    if (type !== 'sell') throw differentRequest();
    return getSaleItem(tx, id);
  });
}

export function updateSale(db: Database, id: number, patch: GoldSaleUpdate): Promise<GoldSaleItem> {
  return db.transaction(async (tx) => {
    const sale = await repo.getSale(tx, id, true);
    if (!sale) throw new NotFoundError(SALE_NOT_FOUND);
    const date = patch.date ?? sale.date;
    const weightGrams = patch.weightGrams ?? sale.weightGrams;
    const fees = Money.of(patch.saleFees ?? sale.saleFees);
    const gross = Money.of(patch.grossProceeds ?? Money.of(sale.purchasePrice).plus(sale.saleFees).toString());
    if (fees.gt(gross)) throw new FinancialRuleError('INVALID_INPUT', 'الخصومات لا يمكن أن تزيد على إجمالي البيع', { field: 'saleFees' });
    const net = gross.minus(fees);
    const walletId = patch.walletId === undefined ? sale.walletId : patch.walletId;

    if (sale.sourcePurchaseId !== null) await assertSaleFits(tx, await requirePiece(tx, sale.sourcePurchaseId), { id, date, weightGrams });
    if (date !== sale.date || walletId !== sale.walletId || !net.eq(sale.purchasePrice)) await assertNotOnClosedStatement(tx, 'gold_sale', id);
    if (walletId) await requireWalletForEdit(tx, walletId, date, walletId !== sale.walletId);
    await repo.updateRow(tx, id, {
      date,
      weightGrams,
      purchasePrice: net.toString(),
      saleFees: fees.toString(),
      walletId,
      description: patch.description,
      notes: patch.notes,
    });
    return getSaleItem(tx, id);
  });
}

/** Deleting a sale returns its weight to the piece and takes its proceeds back out of the wallet (one row: both at once). */
export function deleteSale(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    if (!(await repo.getSale(tx, id, true))) throw new NotFoundError(SALE_NOT_FOUND);
    await assertNotOnClosedStatement(tx, 'gold_sale', id);
    await repo.deleteRow(tx, id);
  });
}

// ---------------------------------------------------------------- profit and loss report

/**
 * Purchases and sales filtered by date, type, karat and wallet, with their
 * totals per day / month / year; the gold held now and all realized profit
 * alongside (those two are not filtered, and stay apart).
 */
export async function getReport(q: Queryable, query: GoldReportQuery): Promise<GoldReport> {
  const o = await getOverview(q, query.metal);
  const rows: GoldReportRow[] = [
    ...o.transactions.map(
      (t): GoldReportRow => ({
        kind: 'buy',
        id: t.id,
        date: t.date,
        karat: t.karat,
        weightGrams: t.weightGrams,
        unitPrice: t.pricePerGram,
        fees: t.commission,
        grossAmount: null,
        total: t.purchasePrice,
        walletId: t.walletId,
        walletName: t.walletName,
        description: t.description,
        sourcePurchaseId: null,
        costOfSold: null,
        realizedProfit: null,
        costBasis: null,
      }),
    ),
    ...o.sales.map(
      (s): GoldReportRow => ({
        kind: 'sell',
        id: s.id,
        date: s.date,
        karat: s.karat,
        weightGrams: s.weightGrams,
        unitPrice: s.grossPricePerGram,
        fees: s.saleFees,
        grossAmount: s.grossProceeds,
        total: s.netProceeds,
        walletId: s.walletId,
        walletName: s.walletName,
        description: s.description,
        sourcePurchaseId: s.sourcePurchaseId,
        costOfSold: s.costOfSold,
        realizedProfit: s.realizedProfit,
        costBasis: s.costBasis,
      }),
    ),
  ];
  const filters = { from: query.from ?? null, to: query.to ?? null, type: query.type, karat: query.karat ?? null, wallet: query.wallet, granularity: query.granularity };
  const report = buildGoldReport(rows, filters);
  const s = o.summary;
  return {
    filters,
    ...report,
    holdings: {
      totalGrams: s.totalGrams,
      totalInvested: s.totalInvested,
      estimatedCurrentValue: s.estimatedCurrentValue,
      totalProfit: s.totalProfit,
      unvaluedCount: s.unvaluedCount,
      unpricedCost: s.unpricedCost,
    },
    realizedAllTime: o.realized,
    combinedProfit: Money.of(o.realized.realizedProfit).plus(s.totalProfit).toString(),
  };
}

export async function setWeightPrice(db: Database, input: GoldWeightPriceUpsert): Promise<GoldWeightPriceItem[]> {
  await repo.upsertWeightPrice(db, input);
  return repo.listWeightPrices(db);
}

export async function removeWeightPrice(db: Database, id: number): Promise<GoldWeightPriceItem[]> {
  if (!(await repo.deleteWeightPrice(db, id))) throw new NotFoundError('سعر الوزن غير موجود');
  return repo.listWeightPrices(db);
}

/**
 * Save a karat's price for a day (the day's latest; other days and karats are
 * untouched) and keep the update in the price history. Repeating the day's
 * current figures writes nothing, so one update is never recorded twice.
 */
export function setMarketPrice(db: Database, input: GoldPriceUpsert) {
  return db.transaction(async (tx) => {
    if (await repo.upsertPrice(tx, input)) {
      await repo.insertPriceUpdate(tx, input);
      // A gold price that changed earns the day's XP (once a day however many karats; silver earns none).
      if (input.metal === 'gold') await awardWithSave(tx, 'daily_gold_prices');
    }
    return repo.latestPrices(tx, input.metal);
  });
}

/** One karat's (or silver fineness's) recorded prices, oldest first (per gram), each day with the updates recorded for it. */
export async function getPriceHistory(q: Queryable, metal: Metal, karat: MetalPurity): Promise<GoldPriceHistory> {
  await repo.syncAutoPrices(q);
  const [days, updates, counts] = await Promise.all([repo.priceDays(q, metal, karat), repo.priceUpdates(q, metal, karat), repo.priceDaysByKarat(q, metal)]);
  const byDay = new Map<string, GoldPriceUpdate[]>();
  for (const { date, ...u } of updates) byDay.set(date, [...(byDay.get(date) ?? []), u]);
  return {
    metal,
    karat,
    currency: requestDisplay().currency,
    unit: 'gram',
    points: days.map((d) => ({ ...d, updates: byDay.get(d.date) ?? [] })),
    daysByKarat: Object.fromEntries(METAL_PURITIES[metal].map((k) => [k, counts.find((c) => c.karat === k)?.days ?? 0])),
  };
}

export function listWeightPrices(q: Queryable): Promise<GoldWeightPriceItem[]> {
  return repo.listWeightPrices(q);
}

// ---------------------------------------------------------------- calculator table (حاسبة الذهب)

const ROW_NOT_FOUND = 'صف الحاسبة غير موجود';

async function assertWeightFree(q: Queryable, karat: GoldKarat, weightGrams: string, exceptId: number | null): Promise<void> {
  if (await repo.calculatorWeightTaken(q, karat, weightGrams, exceptId)) {
    throw new FinancialRuleError('INVALID_INPUT', `يوجد صف عيار ${karat} بوزن ${weightGrams} جرام بالفعل — عدّله بدلاً من إضافة صف جديد`, { field: 'weightGrams' });
  }
}

/** One karat's L2 / L3 and its rows with R and S calculated from them, and how many rows each karat has. */
async function calculatorView(q: Queryable, karat: GoldKarat): Promise<GoldCalculatorView> {
  await repo.syncAutoPrices(q);
  const [rows, latest, counts] = await Promise.all([repo.listCalculatorRows(q, karat), repo.latestPrices(q, 'gold'), repo.calculatorRowCounts(q)]);
  const prices = calculatorPrices(latest, karat);
  return {
    karat,
    prices,
    rows: rows.map((r) => ({ ...r, ...calculatorRowTotals(r, prices) })),
    rowCounts: Object.fromEntries(GOLD_KARATS.map((k) => [k, counts.find((c) => c.karat === k)?.rows ?? 0])) as Record<GoldKarat, number>,
  };
}

/** The account's calculator of one karat (24 by default; the starting 24K rows are added the first time, once). */
export function getCalculator(db: Database, karat: GoldKarat = 24): Promise<GoldCalculatorView> {
  return db.transaction(async (tx) => {
    await repo.seedCalculator(tx);
    return calculatorView(tx, karat);
  });
}

export function createCalculatorRow(db: Database, input: GoldCalculatorRowInput): Promise<GoldCalculatorView> {
  return db.transaction(async (tx) => {
    await repo.seedCalculator(tx);
    await assertWeightFree(tx, input.karat, input.weightGrams, null);
    await repo.insertCalculatorRow(tx, input);
    return calculatorView(tx, input.karat);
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
    const karat = (row.karat ?? 24) as GoldKarat;
    await assertWeightFree(tx, karat, next.weightGrams, id);
    await repo.updateCalculatorRow(tx, id, next);
    return calculatorView(tx, karat);
  });
}

export function deleteCalculatorRow(db: Database, id: number): Promise<GoldCalculatorView> {
  return db.transaction(async (tx) => {
    const row = await repo.getCalculatorRow(tx, id);
    if (!row || !(await repo.deleteCalculatorRow(tx, id))) throw new NotFoundError(ROW_NOT_FOUND);
    return calculatorView(tx, (row.karat ?? 24) as GoldKarat);
  });
}
