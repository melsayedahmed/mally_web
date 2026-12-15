/**
 * MCP tools for stocks and portfolios (Egyptian exchange), on top of the
 * app's own investment services, in the caller's data scope.
 *
 * - Read: one portfolio in detail; its reports (realized profit/loss,
 *   performance, risk, decisions, concentration, dividends); market
 *   intelligence (news, scanner, command center).
 * - Write (prepare → confirm, like every MCP write): a buy or sell, a manual
 *   price, a dividend, receiving an expected dividend, and cash in or out of a
 *   portfolio. Nothing is ever deleted, reversed or corrected from here.
 *
 * Names (portfolio, stock, wallet) are resolved inside the account's own
 * records; ids never come from the client. Every input goes through the
 * app's Zod schemas when prepared and again when confirmed, and the services
 * check every rule (holdings, cash, dates) when the action runs.
 */
import {
  type IsoDate,
  Money,
  dividendGross,
  formatMoney,
  investmentAssetSchema,
  investmentDividendReceiveSchema,
  investmentDividendSchema,
  investmentPriceSchema,
  investmentRealizedQuerySchema,
  investmentTransactionSchema,
  tradeGross,
} from '@pfm/shared';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { latinDigits } from '../ai/tools';
import { loadDirectory, match } from '../ai/resolve';
import type { Database, Queryable } from '../db/client';
import * as decisions from '../services/investment-decisions.service';
import * as ins from '../services/investment-insights.service';
import * as intelligence from '../services/investment-intelligence.service';
import * as plan from '../services/investment-planning.service';
import * as inv from '../services/investments.service';
import type { ToolContext } from './tools';

/** What tools.ts lends this module (its answers, scope, rate limit and pending store). */
export interface ToolKit {
  ok: (data: Record<string, unknown>) => CallToolResult;
  fail: (message: string) => CallToolResult;
  asCaller: (ctx: ToolContext, fn: (q: Database) => Promise<CallToolResult>) => Promise<CallToolResult>;
  writeAllowed: (ctx: ToolContext) => Promise<CallToolResult | null>;
  savePending: (q: Queryable, ctx: ToolContext, tool: string, payload: InvestmentPending, preview: Record<string, unknown>) => Promise<CallToolResult>;
  ruleError: (message: string) => Error;
  annotations: { read: Record<string, boolean>; prepare: Record<string, boolean> };
}

type TxInput = z.output<typeof investmentTransactionSchema>;
type AssetInput = z.output<typeof investmentAssetSchema>;

/** A prepared investment action, stored until it is confirmed (re-validated then). */
export type InvestmentPending =
  | { tool: 'investment_transaction'; portfolioId: number; newAsset: AssetInput | null; input: TxInput }
  | { tool: 'stock_price'; portfolioId: number; assetId: number; input: z.output<typeof investmentPriceSchema> }
  | { tool: 'dividend_create'; portfolioId: number; input: z.output<typeof investmentDividendSchema> }
  | { tool: 'dividend_receive'; portfolioId: number; dividendId: number; input: z.output<typeof investmentDividendReceiveSchema> };

export const INVESTMENT_PENDING_TOOLS: ReadonlySet<string> = new Set(['investment_transaction', 'stock_price', 'dividend_create', 'dividend_receive']);

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
/** A price reading's time: to the minute or to the second. */
const readingTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:MM or HH:MM:SS (24-hour)');
const decimalArg = (what: string) => z.union([z.string().max(40), z.number()]).describe(what);
const portfolioArg = z.string().max(100).describe('Portfolio — by name, as it appears in the app. Optional when the user has only one.');
const stockArg = z.string().max(120).describe('Stock — its name or ticker symbol (e.g. "COMI"), as recorded in the portfolio.');

/** "1,250.5" / "١٢٥٠" / 1250.5 → "1250.5" (the schemas then check the format). */
const num = (v: string | number | undefined | null): string | undefined => (v === undefined || v === null ? undefined : latinDigits(String(v)).replace(/[,\s٬]/g, '').replace('٫', '.'));

// ======================================================================= lookups

type Named = { id: number; name: string };

async function portfoliosOf(q: Queryable, ctx: ToolContext) {
  const ov = await inv.getOverview(q, ctx.market, ctx.today());
  return ov.portfolios.map((s) => ({ id: s.portfolio.id, name: s.portfolio.name, status: s.portfolio.status }));
}

function pickPortfolio(kit: ToolKit, list: (Named & { status: string })[], arg: string | undefined, forWrite: boolean): Named {
  const pool = forWrite ? list.filter((p) => p.status === 'active') : list;
  if (!pool.length) throw kit.ruleError('لا توجد محافظ استثمار نشطة. أنشئ محفظة من صفحة «الاستثمارات» أولاً.');
  const names = pool.map((p) => p.name).join('، ');
  if (!arg) {
    if (pool.length === 1) return pool[0]!;
    throw kit.ruleError(`حدد المحفظة. المتاح: ${names}`);
  }
  const m = match(pool, arg);
  if (m.kind === 'one') return m.item;
  throw kit.ruleError(m.kind === 'many' ? `أكثر من محفظة تطابق «${arg}»: ${m.items.map((p) => p.name).join('، ')}` : `لا توجد محفظة باسم «${arg}». المتاح: ${names}`);
}

type Asset = { id: number; name: string; symbol: string | null };

/** A stock in a portfolio, by ticker (exact, any case) or by name. */
function findStock(assets: readonly Asset[], arg: string): { kind: 'one'; item: Asset } | { kind: 'many'; items: Asset[] } | { kind: 'none' } {
  const sym = arg.trim().toUpperCase();
  const bySymbol = assets.filter((a) => a.symbol && a.symbol.toUpperCase() === sym);
  if (bySymbol.length === 1) return { kind: 'one', item: bySymbol[0]! };
  const m = match(assets, arg);
  return m.kind === 'one' ? { kind: 'one', item: m.item } : m;
}

const stockLabel = (a: Asset) => (a.symbol ? `${a.name} (${a.symbol})` : a.name);

function pickStock(kit: ToolKit, assets: readonly Asset[], arg: string, portfolio: string): Asset {
  const r = findStock(assets, arg);
  if (r.kind === 'one') return r.item;
  if (r.kind === 'many') throw kit.ruleError(`أكثر من سهم يطابق «${arg}»: ${r.items.map(stockLabel).join('، ')}`);
  throw kit.ruleError(`لا يوجد سهم «${arg}» في محفظة «${portfolio}». المتاح: ${assets.map(stockLabel).join('، ') || '—'}`);
}

async function detailOf(q: Queryable, ctx: ToolContext, portfolioId: number) {
  return inv.getPortfolioDetail(q, ctx.market, portfolioId, ctx.today());
}

const holdingQty = (d: Awaited<ReturnType<typeof detailOf>>, assetId: number) => d.holdings.find((h) => h.asset.id === assetId)?.quantity ?? '0';

// ======================================================================= read tools

const REPORTS = ['realized', 'performance', 'risk', 'decisions', 'concentration', 'dividends'] as const;

export function registerInvestmentReadTools(server: McpServer, ctx: ToolContext, kit: ToolKit) {
  server.registerTool(
    'get_portfolio',
    {
      title: 'Stock portfolio detail',
      description:
        "One investment portfolio in detail: its figures (value, cost, realized and unrealized gain, dividends, cash), every holding (quantity, average cost, latest price and its date, market value, gain), today's change, allocation and its latest transactions. Use get_investments for all portfolios at once.",
      inputSchema: { portfolio: portfolioArg.optional(), transactions: z.number().int().min(0).max(100).optional().describe('How many of the latest transactions to include (default 20).') },
      annotations: kit.annotations.read,
    },
    (a) =>
      kit.asCaller(ctx, async (q) => {
        const p = pickPortfolio(kit, await portfoliosOf(q, ctx), a.portfolio, false);
        const d = await detailOf(q, ctx, p.id);
        return kit.ok({
          portfolio: { name: d.portfolio.name, status: d.portfolio.status, currency: d.portfolio.currency },
          figures: d.figures,
          account: d.account,
          dayChange: d.dayChange,
          holdings: d.holdings
            .filter((h) => h.open)
            .map((h) => ({
              stock: h.asset.name,
              symbol: h.asset.symbol,
              sector: h.asset.sector,
              quantity: h.quantity,
              averageCost: h.averageCost,
              costBasis: h.costBasis,
              price: h.price ? { value: h.price.price, date: h.price.date, source: h.price.source, stale: h.price.stale } : null,
              marketValue: h.marketValue,
              unrealized: h.unrealized,
              unrealizedPercent: h.unrealizedPercent,
              realized: h.realized,
              dividends: h.dividends,
            })),
          closedStocks: d.holdings.filter((h) => !h.open).map((h) => ({ stock: h.asset.name, symbol: h.asset.symbol, realized: h.realized, dividends: h.dividends })),
          allocation: d.allocation,
          latestTransactions: d.transactions
            .slice(-(a.transactions ?? 20))
            .reverse()
            .map((t) => ({ date: t.tradeDate, type: t.type, stock: t.assetName, quantity: t.quantity, unitPrice: t.unitPrice, net: (t as { netAmount?: string }).netAmount, notes: t.notes })),
        });
      }),
  );

  server.registerTool(
    'get_stock_report',
    {
      title: 'Stock portfolio report',
      description:
        'A stock-exchange report: realized (realized profit/loss from sales and dividends, optionally for a period or one stock — across all portfolios unless one is named), performance (returns over periods, benchmark, volatility, drawdown), risk (stop-loss and exit plan per holding), decisions (hold / review / exit signals from the user\'s own rules), concentration (weight of each stock and sector vs the limits) or dividends (expected and received). Read-only.',
      inputSchema: {
        report: z.enum(REPORTS),
        portfolio: portfolioArg.optional(),
        stock: stockArg.optional().describe('realized only: one stock.'),
        from: date.optional().describe('realized only: YYYY-MM-DD.'),
        to: date.optional().describe('realized only: YYYY-MM-DD.'),
      },
      annotations: kit.annotations.read,
    },
    (a) =>
      kit.asCaller(ctx, async (q) => {
        const today = ctx.today();
        const list = await portfoliosOf(q, ctx);
        if (a.report === 'realized') {
          const p = a.portfolio ? pickPortfolio(kit, list, a.portfolio, false) : null;
          let assetId: number | undefined;
          if (a.stock) {
            const pool = p ? [p] : list;
            const assets = (await Promise.all(pool.map(async (x) => (await detailOf(q, ctx, x.id)).assets))).flat();
            assetId = pickStock(kit, assets, a.stock, p?.name ?? '—').id;
          }
          const f = investmentRealizedQuerySchema.parse({ portfolioId: p?.id, assetId, from: a.from, to: a.to });
          return kit.ok({ report: 'realized', portfolio: p?.name ?? null, data: await plan.realizedReport(q, ctx.market, today, f) });
        }
        const p = pickPortfolio(kit, list, a.portfolio, false);
        const data =
          a.report === 'performance'
            ? await ins.performanceAnalysis(q as Database, ctx.market, p.id, today, {})
            : a.report === 'risk'
              ? await intelligence.riskReport(q, ctx.market, p.id, today)
              : a.report === 'decisions'
                ? await decisions.decisionReport(q, ctx.market, p.id, today)
                : a.report === 'concentration'
                  ? await plan.concentrationView(q as Database, ctx.market, p.id, today)
                  : await ins.getDividends(q, p.id);
        return kit.ok({ report: a.report, portfolio: p.name, data });
      }),
  );

  server.registerTool(
    'get_market_intelligence',
    {
      title: 'Market intelligence',
      description:
        'Egyptian-exchange market intelligence from the prices and news the app has: news (market and company news, optionally searched), scanner (the user\'s stocks ranked by price signals) or overview (the investments command center: what needs attention across portfolios). Read-only; not investment advice.',
      inputSchema: { view: z.enum(['news', 'scanner', 'overview']), search: z.string().max(100).optional().describe('news only: words to search for.') },
      annotations: kit.annotations.read,
    },
    (a) =>
      kit.asCaller(ctx, async (q) => {
        const today = ctx.today();
        const data =
          a.view === 'news'
            ? await intelligence.marketIntel(q, ctx.market, today, new Date(), { search: a.search })
            : a.view === 'scanner'
              ? await intelligence.scanner(q, ctx.market, today)
              : await intelligence.commandCenter(q, ctx.market, today);
        return kit.ok({ view: a.view, data });
      }),
  );
}

// ======================================================================= write tools (prepare → confirm)

export function registerInvestmentWriteTools(server: McpServer, ctx: ToolContext, kit: ToolKit) {
  /** Rate limit first, then one transaction as the caller. */
  const prepare = (fn: (q: Database) => Promise<CallToolResult>) => async () => (await kit.writeAllowed(ctx)) ?? kit.asCaller(ctx, fn);

  server.registerTool(
    'prepare_stock_trade',
    {
      title: 'Prepare a stock buy or sell',
      description:
        'Prepare recording a buy or a sell of shares in one of the user\'s portfolios (EGP). Buying a stock that is not in the portfolio yet adds it (give its ticker in symbol). Returns a preview with the gross amount, fees, the total and the holding before and after; nothing is saved until confirm_action.',
      inputSchema: {
        side: z.enum(['buy', 'sell']),
        stock: stockArg,
        symbol: z.string().max(20).optional().describe('buy of a new stock only: its ticker symbol.'),
        quantity: decimalArg('Number of shares.'),
        price: decimalArg('Price per share in EGP.'),
        fees: decimalArg('Brokerage and other fees in EGP (default 0).').optional(),
        taxes: decimalArg('Taxes in EGP (default 0).').optional(),
        portfolio: portfolioArg.optional(),
        date: date.optional().describe('Trade date YYYY-MM-DD; default today.'),
        time: time.optional(),
        notes: z.string().max(500).optional(),
        fund_from_new_capital: z.boolean().optional().describe('buy only: true to record a capital deposit of the cost on the same date (when the cash was not in the portfolio).'),
      },
      annotations: kit.annotations.prepare,
    },
    (a) =>
      prepare(async (q) => {
        const p = pickPortfolio(kit, await portfoliosOf(q, ctx), a.portfolio, true);
        const d = await detailOf(q, ctx, p.id);
        const found = findStock(d.assets, a.stock);
        if (found.kind === 'many') throw kit.ruleError(`أكثر من سهم يطابق «${a.stock}»: ${found.items.map(stockLabel).join('، ')}`);
        if (found.kind === 'none' && a.side === 'sell') throw kit.ruleError(`لا يوجد سهم «${a.stock}» في محفظة «${p.name}». المتاح: ${d.assets.map(stockLabel).join('، ') || '—'}`);
        const asset = found.kind === 'one' ? found.item : null;
        const newAsset = asset ? null : investmentAssetSchema.parse({ name: a.stock, symbol: a.symbol ? a.symbol.toUpperCase() : null });
        const raw = {
          type: a.side,
          assetId: asset?.id ?? 1, // a new stock gets its id when the action runs
          quantity: num(a.quantity),
          unitPrice: num(a.price),
          fees: num(a.fees) ?? '0',
          taxes: num(a.taxes) ?? '0',
          tradeDate: a.date ?? ctx.today(),
          tradeTime: a.time ?? null,
          notes: a.notes ?? null,
          ...(a.side === 'buy' ? { fundFromNewCapital: a.fund_from_new_capital ?? false } : {}),
        };
        const input = investmentTransactionSchema.parse(raw) as Extract<TxInput, { type: 'buy' | 'sell' }>;
        const before = asset ? holdingQty(d, asset.id) : '0';
        if (input.type === 'sell' && Number(input.quantity) > Number(before)) throw kit.ruleError(`لا يمكن بيع ${input.quantity} سهم — المتاح في المحفظة ${before} فقط.`);
        const gross = tradeGross(input.quantity, input.unitPrice);
        const charges = Money.of(input.fees).plus(input.taxes);
        const total = input.type === 'buy' ? Money.of(gross).plus(charges) : Money.of(gross).minus(charges);
        const after = (Number(before) + (input.type === 'buy' ? 1 : -1) * Number(input.quantity)).toString();
        const name = asset ? stockLabel(asset) : stockLabel({ id: 0, name: newAsset!.name ?? a.stock, symbol: newAsset!.symbol ?? null });
        const preview = {
          title: input.type === 'buy' ? 'شراء أسهم' : 'بيع أسهم',
          portfolio: p.name,
          stock: name,
          newStock: !asset,
          date: input.tradeDate,
          quantity: input.quantity,
          price: input.unitPrice,
          gross,
          fees: input.fees,
          taxes: input.taxes,
          [input.type === 'buy' ? 'totalCost' : 'netProceeds']: total.toString(),
          holdingBefore: before,
          holdingAfter: after,
          text: `${input.type === 'buy' ? 'شراء' : 'بيع'} ${input.quantity} سهم ${name} بسعر ${input.unitPrice} — ${input.type === 'buy' ? 'التكلفة' : 'الصافي'} ${formatMoney(total.toString())} (${p.name})${asset ? '' : ' — سهم جديد يُضاف للمحفظة'}`,
        };
        return kit.savePending(q, ctx, 'prepare_stock_trade', { tool: 'investment_transaction', portfolioId: p.id, newAsset, input }, preview);
      })(),
  );

  server.registerTool(
    'prepare_stock_price',
    {
      title: 'Prepare a stock price update',
      description:
        "Prepare recording a stock's price manually (the price per share on a date, optionally at a time of day). The portfolio's value, gains and decision signals then use it. Returns a preview with the previous price and the change; nothing is saved until confirm_action.",
      inputSchema: {
        stock: stockArg,
        price: decimalArg('The price per share in EGP.'),
        portfolio: portfolioArg.optional().describe('Only needed when the same stock is in more than one portfolio.'),
        date: date.optional().describe('YYYY-MM-DD; default today.'),
        time: readingTime.optional().describe('HH:MM or HH:MM:SS for an intraday reading; leave out for the day\'s price.'),
        note: z.string().max(300).optional(),
      },
      annotations: kit.annotations.prepare,
    },
    (a) =>
      prepare(async (q) => {
        const list = (await portfoliosOf(q, ctx)).filter((p) => p.status === 'active');
        const pool = a.portfolio ? [pickPortfolio(kit, list, a.portfolio, true)] : list;
        const hits: { p: Named; asset: Asset; d: Awaited<ReturnType<typeof detailOf>> }[] = [];
        for (const p of pool) {
          const d = await detailOf(q, ctx, p.id);
          const r = findStock(d.assets, a.stock);
          if (r.kind === 'one') hits.push({ p, asset: r.item, d });
          if (r.kind === 'many') throw kit.ruleError(`أكثر من سهم يطابق «${a.stock}» في «${p.name}»: ${r.items.map(stockLabel).join('، ')}`);
        }
        if (!hits.length) throw kit.ruleError(`لا يوجد سهم «${a.stock}» في ${a.portfolio ? `محفظة «${pool[0]!.name}»` : 'محافظك النشطة'}.`);
        if (hits.length > 1) throw kit.ruleError(`السهم «${a.stock}» موجود في أكثر من محفظة: ${hits.map((h) => h.p.name).join('، ')} — حدد المحفظة.`);
        const { p, asset, d } = hits[0]!;
        const input = investmentPriceSchema.parse({ price: num(a.price), priceDate: a.date ?? ctx.today(), priceTime: a.time ?? null, note: a.note ?? null });
        const current = d.holdings.find((h) => h.asset.id === asset.id)?.price ?? null;
        const change = current && Number(current.price) > 0 ? (((Number(input.price) - Number(current.price)) / Number(current.price)) * 100).toFixed(2) : null;
        const preview = {
          title: 'تحديث سعر سهم',
          portfolio: p.name,
          stock: stockLabel(asset),
          date: input.priceDate,
          time: input.priceTime,
          previous: current ? { price: current.price, date: current.date } : null,
          new: input.price,
          changePercent: change,
          text: `${stockLabel(asset)}: ${current ? current.price : '—'} → ${input.price} (${input.priceDate}${input.priceTime ? ` ${input.priceTime}` : ''})`,
        };
        return kit.savePending(q, ctx, 'prepare_stock_price', { tool: 'stock_price', portfolioId: p.id, assetId: asset.id, input }, preview);
      })(),
  );

  server.registerTool(
    'prepare_dividend',
    {
      title: 'Prepare a stock dividend',
      description:
        'Prepare recording a cash dividend of a stock: expected (announced, not paid yet) or already received (it then counts as dividend income in the portfolio). The eligible shares default to the current holding. Returns a preview with gross, fees, taxes and net; nothing is saved until confirm_action. To mark an existing expected dividend as received, use prepare_dividend_receipt instead.',
      inputSchema: {
        stock: stockArg,
        per_share: decimalArg('Cash per share in EGP.'),
        payment_date: date.describe('Payment date YYYY-MM-DD.'),
        received: z.boolean().optional().describe('true if the money was already received (default false: expected).'),
        quantity: decimalArg('Eligible shares; default the current holding.').optional(),
        fees: decimalArg('Fees in EGP (default 0).').optional(),
        taxes: decimalArg('Withholding tax in EGP (default 0).').optional(),
        ex_date: date.optional(),
        portfolio: portfolioArg.optional(),
        notes: z.string().max(500).optional(),
      },
      annotations: kit.annotations.prepare,
    },
    (a) =>
      prepare(async (q) => {
        const p = pickPortfolio(kit, await portfoliosOf(q, ctx), a.portfolio, true);
        const d = await detailOf(q, ctx, p.id);
        const asset = pickStock(kit, d.assets, a.stock, p.name);
        const quantity = num(a.quantity) ?? holdingQty(d, asset.id);
        if (!(Number(quantity) > 0)) throw kit.ruleError(`لا توجد أسهم من ${stockLabel(asset)} في المحفظة — حدد عدد الأسهم المستحقة.`);
        const input = investmentDividendSchema.parse({
          assetId: asset.id,
          status: a.received ? 'received' : 'expected',
          perShare: num(a.per_share),
          quantity,
          fees: num(a.fees) ?? '0',
          taxes: num(a.taxes) ?? '0',
          exDate: a.ex_date ?? null,
          paymentDate: a.payment_date,
          notes: a.notes ?? null,
        });
        const gross = dividendGross(input.perShare, input.quantity);
        const net = Money.of(gross).minus(input.fees).minus(input.taxes).toString();
        const preview = {
          title: input.status === 'received' ? 'توزيع أرباح مستلم' : 'توزيع أرباح متوقع',
          portfolio: p.name,
          stock: stockLabel(asset),
          status: input.status,
          paymentDate: input.paymentDate,
          perShare: input.perShare,
          quantity: input.quantity,
          gross,
          fees: input.fees,
          taxes: input.taxes,
          net,
          text: `توزيع ${stockLabel(asset)}: ${input.perShare} × ${input.quantity} = ${formatMoney(gross)} — الصافي ${formatMoney(net)} (${input.status === 'received' ? 'مستلم' : 'متوقع'} ${input.paymentDate})`,
        };
        return kit.savePending(q, ctx, 'prepare_dividend', { tool: 'dividend_create', portfolioId: p.id, input }, preview);
      })(),
  );

  server.registerTool(
    'prepare_dividend_receipt',
    {
      title: 'Prepare receiving an expected dividend',
      description:
        'Prepare marking a dividend already recorded as expected / announced / confirmed as received, which records its dividend income in the portfolio. Returns a preview; nothing is saved until confirm_action.',
      inputSchema: {
        stock: stockArg,
        payment_date: date.optional().describe('The recorded payment date, to pick one when the stock has several pending dividends.'),
        received_on: date.optional().describe('When it was received, YYYY-MM-DD; default today.'),
        portfolio: portfolioArg.optional(),
      },
      annotations: kit.annotations.prepare,
    },
    (a) =>
      prepare(async (q) => {
        const p = pickPortfolio(kit, await portfoliosOf(q, ctx), a.portfolio, true);
        const d = await detailOf(q, ctx, p.id);
        const asset = pickStock(kit, d.assets, a.stock, p.name);
        const pending = (await ins.getDividends(q, p.id)).records.filter((r) => r.assetId === asset.id && r.status !== 'received' && r.status !== 'cancelled' && (!a.payment_date || r.paymentDate === a.payment_date));
        if (!pending.length) throw kit.ruleError(`لا يوجد توزيع منتظر لـ ${stockLabel(asset)}${a.payment_date ? ` بتاريخ ${a.payment_date}` : ''}. استخدم prepare_dividend لتسجيله.`);
        if (pending.length > 1) throw kit.ruleError(`لـ ${stockLabel(asset)} أكثر من توزيع منتظر — حدد payment_date: ${pending.map((r) => `${r.paymentDate} (${formatMoney(r.net)})`).join('، ')}`);
        const r = pending[0]!;
        const input = investmentDividendReceiveSchema.parse({ date: a.received_on ?? ctx.today(), linkTransactionId: null });
        const preview = {
          title: 'استلام توزيع أرباح',
          portfolio: p.name,
          stock: stockLabel(asset),
          paymentDate: r.paymentDate,
          receivedOn: input.date,
          perShare: r.perShare,
          quantity: r.quantity,
          net: r.net,
          text: `استلام توزيع ${stockLabel(asset)} بصافي ${formatMoney(r.net)} بتاريخ ${input.date}`,
        };
        return kit.savePending(q, ctx, 'prepare_dividend_receipt', { tool: 'dividend_receive', portfolioId: p.id, dividendId: r.id, input }, preview);
      })(),
  );

  server.registerTool(
    'prepare_portfolio_cash',
    {
      title: 'Prepare cash in or out of a portfolio',
      description:
        'Prepare a deposit of cash into an investment portfolio or a withdrawal out of it — from / to one of the user\'s wallets, or without a wallet (outside money). Returns a preview; nothing is saved until confirm_action.',
      inputSchema: {
        kind: z.enum(['deposit', 'withdrawal']),
        amount: decimalArg('Amount in EGP.'),
        wallet: z.string().max(100).optional().describe('Wallet the money comes from (deposit) or goes to (withdrawal), by name; leave out for no wallet.'),
        portfolio: portfolioArg.optional(),
        date: date.optional(),
        notes: z.string().max(500).optional(),
      },
      annotations: kit.annotations.prepare,
    },
    (a) =>
      prepare(async (q) => {
        const p = pickPortfolio(kit, await portfoliosOf(q, ctx), a.portfolio, true);
        let wallet: Named | null = null;
        if (a.wallet) {
          const ws = (await loadDirectory(q)).wallets;
          const m = match(ws, a.wallet);
          if (m.kind !== 'one') throw kit.ruleError(m.kind === 'many' ? `أكثر من محفظة تطابق «${a.wallet}»: ${m.items.map((w) => w.name).join('، ')}` : `لا توجد محفظة باسم «${a.wallet}». المتاح: ${ws.map((w) => w.name).join('، ')}`);
          wallet = m.item;
        }
        const input = investmentTransactionSchema.parse({ type: a.kind, amount: num(a.amount), walletId: wallet?.id ?? null, tradeDate: a.date ?? ctx.today(), tradeTime: null, notes: a.notes ?? null });
        const amount = (input as { amount: string }).amount;
        const preview = {
          title: a.kind === 'deposit' ? 'إيداع في محفظة الاستثمار' : 'سحب من محفظة الاستثمار',
          portfolio: p.name,
          amount,
          wallet: wallet?.name ?? null,
          date: input.tradeDate,
          text: `${a.kind === 'deposit' ? 'إيداع' : 'سحب'} ${formatMoney(amount)} ${a.kind === 'deposit' ? 'في' : 'من'} «${p.name}»${wallet ? ` ${a.kind === 'deposit' ? 'من' : 'إلى'} «${wallet.name}»` : ' (بدون محفظة)'}`,
        };
        return kit.savePending(q, ctx, 'prepare_portfolio_cash', { tool: 'investment_transaction', portfolioId: p.id, newAsset: null, input }, preview);
      })(),
  );
}

/**
 * Run a confirmed investment action through the app's services (inside the
 * caller's savepoint). The stored input is validated again; the confirmation
 * id is the idempotency key, so a retry never records twice.
 */
export async function executeInvestment(db: Database, ctx: ToolContext, payload: InvestmentPending, confirmationId: string, today: IsoDate): Promise<{ message: string; portfolioId: number }> {
  if (payload.tool === 'investment_transaction') {
    const input = investmentTransactionSchema.parse({ ...payload.input, requestId: confirmationId });
    if (payload.newAsset && (input.type === 'buy' || input.type === 'sell')) {
      const assetId = await inv.addAsset(db, ctx.market, payload.portfolioId, investmentAssetSchema.parse(payload.newAsset));
      await inv.recordTransaction(db, payload.portfolioId, { ...input, assetId }, today);
    } else {
      await inv.recordTransaction(db, payload.portfolioId, input, today);
    }
    const message = input.type === 'buy' ? 'تم تسجيل الشراء' : input.type === 'sell' ? 'تم تسجيل البيع' : input.type === 'deposit' ? 'تم تسجيل الإيداع' : 'تم تسجيل السحب';
    return { message, portfolioId: payload.portfolioId };
  }
  if (payload.tool === 'stock_price') {
    await inv.setPrice(db, ctx.market, payload.assetId, investmentPriceSchema.parse(payload.input), today);
    return { message: 'تم حفظ السعر', portfolioId: payload.portfolioId };
  }
  if (payload.tool === 'dividend_create') {
    await ins.createDividend(db, investmentDividendSchema.parse({ ...payload.input, requestId: confirmationId }), today);
    return { message: 'تم تسجيل التوزيع', portfolioId: payload.portfolioId };
  }
  await ins.receiveDividend(db, payload.dividendId, investmentDividendReceiveSchema.parse({ ...payload.input, requestId: confirmationId }), today);
  return { message: 'تم تسجيل استلام التوزيع', portfolioId: payload.portfolioId };
}

/** After a saved price: re-check the portfolio's decision signals, as the app does. A failure never undoes the price. */
export async function afterPrice(ctx: ToolContext, db: Database, portfolioId: number) {
  // Its own savepoint: a failure rolls back only the check, never the caller's transaction.
  await db.transaction((tx) => decisions.monitorDecisions(tx, ctx.market, portfolioId, ctx.today())).catch(() => undefined);
}
