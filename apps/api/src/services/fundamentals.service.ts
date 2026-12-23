/**
 * Fundamentals and the calendar (EGX upgrade, phase 5). Your entered company figures with the ratios they give at your
 * latest price, and one calendar of the dates you record plus your recorded dividends and corporate actions.
 * Nothing reaches an outside service; nothing is filled in.
 */
import {
  CALENDAR_KIND_LABELS,
  type CalendarEntry,
  type CalendarEventInput,
  FinanceDecimal,
  FinancialRuleError,
  type FundamentalsInput,
  type FundamentalsRecord,
  type FundamentalsView,
  type IsoDate,
  addDays,
  dividendYield,
  priceRatio,
  t,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import * as actionsRepo from '../repositories/investment-actions.repo';
import * as insightsRepo from '../repositories/investment-insights.repo';
import * as repo from '../repositories/investments.repo';
import { loadComputed, requireAsset, requirePortfolio } from './investments.service';

const FUND = 'id, symbol, period_end AS "periodEnd", eps_ttm::text AS "epsTtm", book_value_per_share::text AS "bookValuePerShare", dividend_per_share::text AS "dividendPerShare", shares_outstanding::text AS "sharesOutstanding", source';

export async function listFundamentals(q: Queryable, symbol: string): Promise<FundamentalsRecord[]> {
  const { rows } = await q.query<FundamentalsRecord>(`SELECT ${FUND} FROM investment_fundamentals WHERE symbol = $1 ORDER BY period_end DESC`, [symbol]);
  return rows;
}

/** Save a period's figures (the same symbol and period end replaces them; the old values stay in audit_log). */
export async function saveFundamentals(db: Database, input: FundamentalsInput, today: IsoDate): Promise<FundamentalsRecord[]> {
  if (input.periodEnd > today) throw new FinancialRuleError('INVALID_INPUT', t('التاريخ لا يمكن أن يكون في المستقبل'), { field: 'periodEnd' });
  return db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO investment_fundamentals (symbol, period_end, eps_ttm, book_value_per_share, dividend_per_share, shares_outstanding, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, symbol, period_end) DO UPDATE SET eps_ttm = EXCLUDED.eps_ttm, book_value_per_share = EXCLUDED.book_value_per_share,
         dividend_per_share = EXCLUDED.dividend_per_share, shares_outstanding = EXCLUDED.shares_outstanding, source = EXCLUDED.source`,
      [input.symbol, input.periodEnd, input.epsTtm, input.bookValuePerShare, input.dividendPerShare, input.sharesOutstanding, input.source],
    );
    return listFundamentals(tx, input.symbol);
  });
}

export async function deleteFundamentals(db: Database, id: number): Promise<void> {
  const { rows } = await db.query('DELETE FROM investment_fundamentals WHERE id = $1 RETURNING id', [id]);
  if (!rows.length) throw new NotFoundError(t('السجل غير موجود'));
}

/** A stock's ratios at your latest price: P/E (EPS TTM), P/B (book value) and dividend yield, with what they rest on. */
export async function assetFundamentals(q: Queryable, market: MarketData, assetId: number, today: IsoDate): Promise<FundamentalsView> {
  const asset = await requireAsset(q, assetId);
  const portfolio = await requirePortfolio(q, asset.portfolioId);
  const { c } = await loadComputed(q, market, portfolio, today, 'latest');
  const holding = c.holdings.find((h) => h.asset.id === assetId);
  const price = holding?.price ? { value: holding.price.price, date: holding.price.date } : null;
  const history = asset.symbol ? await listFundamentals(q, asset.symbol) : [];
  const latest = history[0] ?? null;
  let dps = latest?.dividendPerShare ?? null;
  let basis: FundamentalsView['dividendBasis'] = dps !== null ? 'entered' : null;
  if (dps === null) {
    // Your dividends of this stock over the last 12 months (by ex-date, else payment date), per share.
    const since = addDays(today, -365);
    const recorded = (await insightsRepo.listDividends(q, portfolio.id)).filter((d) => d.assetId === assetId && d.status !== 'cancelled' && d.status !== 'expected' && (d.exDate ?? d.paymentDate) > since);
    if (recorded.length) {
      dps = recorded.reduce((s, d) => s.plus(d.perShare), new FinanceDecimal(0)).toFixed(4);
      basis = 'recorded';
    }
  }
  const cap = price && latest?.sharesOutstanding ? new FinanceDecimal(price.value).times(latest.sharesOutstanding).toFixed(0) : null;
  return {
    assetId,
    symbol: asset.symbol,
    price,
    latest,
    history,
    pe: priceRatio(price?.value ?? null, latest?.epsTtm ?? null),
    pb: priceRatio(price?.value ?? null, latest?.bookValuePerShare ?? null),
    dividendYield: dividendYield(price?.value ?? null, dps),
    dividendBasis: basis,
    dividendPerShare: dps,
    marketCap: cap,
  };
}

// ---------------------------------------------------------------- calendar

const EVENT = 'id, symbol, kind, event_date AS "eventDate", title, notes, url';

export async function saveCalendarEvent(db: Database, input: CalendarEventInput, id?: number): Promise<number> {
  if (id) {
    const { rows } = await db.query<{ id: number }>('UPDATE market_calendar_events SET symbol = $1, kind = $2, event_date = $3, title = $4, notes = $5, url = $6 WHERE id = $7 RETURNING id', [
      input.symbol,
      input.kind,
      input.eventDate,
      input.title,
      input.notes,
      input.url,
      id,
    ]);
    if (!rows.length) throw new NotFoundError(t('الموعد غير موجود'));
    return id;
  }
  const { rows } = await db.query<{ id: number }>('INSERT INTO market_calendar_events (symbol, kind, event_date, title, notes, url) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [
    input.symbol,
    input.kind,
    input.eventDate,
    input.title,
    input.notes,
    input.url,
  ]);
  return rows[0]!.id;
}

export async function deleteCalendarEvent(db: Database, id: number): Promise<void> {
  const { rows } = await db.query('DELETE FROM market_calendar_events WHERE id = $1 RETURNING id', [id]);
  if (!rows.length) throw new NotFoundError(t('الموعد غير موجود'));
}

/** Every date between `from` and `to`: yours, your recorded dividends (ex-date and payment) and corporate actions. */
export async function calendar(q: Queryable, from: IsoDate, to: IsoDate): Promise<CalendarEntry[]> {
  const portfolios = (await repo.listPortfolios(q)).filter((p) => p.status === 'active');
  const assets = await repo.listAssets(q);
  const txs = await repo.listAllTransactions(q);
  const heldSymbols = new Set<string>();
  for (const a of assets) {
    if (!a.symbol || !portfolios.some((p) => p.id === a.portfolioId)) continue;
    const qty = txs.filter((x) => x.assetId === a.id && !x.reversedAt && (x.type === 'buy' || x.type === 'sell')).reduce((s, x) => s.plus(x.type === 'buy' ? (x.quantity ?? '0') : `-${x.quantity ?? '0'}`), new FinanceDecimal(0));
    if (qty.gt(0)) heldSymbols.add(a.symbol);
  }
  const held = (s: string | null) => (s ? heldSymbols.has(s) : false);
  const out: CalendarEntry[] = [];
  const { rows } = await q.query<{ id: number; symbol: string | null; kind: CalendarEntry['kind']; eventDate: IsoDate; title: string; notes: string | null; url: string | null }>(
    `SELECT ${EVENT} FROM market_calendar_events WHERE event_date BETWEEN $1 AND $2 ORDER BY event_date, id`,
    [from, to],
  );
  for (const e of rows) out.push({ key: `e:${e.id}`, id: e.id, source: 'event', kind: e.kind, date: e.eventDate, symbol: e.symbol, title: e.title, notes: e.notes, url: e.url, held: held(e.symbol) });
  for (const p of portfolios) {
    for (const d of await insightsRepo.listDividends(q, p.id)) {
      if (d.status === 'cancelled') continue;
      const name = d.symbol ?? d.assetName;
      if (d.exDate && d.exDate >= from && d.exDate <= to)
        out.push({ key: `dx:${d.id}`, id: d.id, source: 'dividend', kind: 'ex_dividend', date: d.exDate, symbol: d.symbol, title: t('{0}: استحقاق كوبون {1} للسهم', [name, d.perShare]), notes: d.notes, url: null, held: held(d.symbol) });
      if (d.paymentDate >= from && d.paymentDate <= to)
        out.push({ key: `dp:${d.id}`, id: d.id, source: 'dividend', kind: 'dividend_payment', date: d.paymentDate, symbol: d.symbol, title: t('{0}: صرف كوبون {1} للسهم', [name, d.perShare]), notes: d.notes, url: null, held: held(d.symbol) });
    }
  }
  for (const a of await actionsRepo.listActions(q)) {
    const date = a.exDate ?? a.effectiveDate;
    if (a.status === 'cancelled' || !date || date < from || date > to) continue;
    out.push({ key: `a:${a.id}`, id: a.id, source: 'action', kind: 'corporate_action', date, symbol: a.symbol, title: `${a.symbol ?? a.assetName}: ${t(CALENDAR_KIND_LABELS.corporate_action)}`, notes: null, url: null, held: held(a.symbol) });
  }
  return out.sort((x, y) => x.date.localeCompare(y.date) || x.key.localeCompare(y.key));
}
