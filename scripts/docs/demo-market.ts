/**
 * The guide's demo market (screenshots only): a handful of listed EGX stocks and the automatic indices, with invented,
 * deterministic prices — the same kind of illustrative figures the demo portfolio uses. Written into the throwaway
 * database before its API starts (stack.ts `prepare`); never into a real one.
 *
 * Today's prices are readings during the session (so «السوق اليوم» shows a live day); the closes before them are
 * history rows (backfill), which never count as the day automatic prices started — the demo portfolio still records
 * its own earlier prices.
 */
import type { Database } from '../../apps/api/src/db/client';

/** [ticker, Arabic name, English name, sector, industry, previous close, now] — invented prices. */
const STOCKS: readonly [string, string, string, string, string, number, number][] = [
  ['COMI', 'البنك التجاري الدولي', 'Commercial International Bank', 'Finance', 'Regional Banks', 95.2, 96.4],
  ['TMGH', 'مجموعة طلعت مصطفى القابضة', 'Talaat Moustafa Group Holding', 'Finance', 'Real Estate Development', 64.1, 63.2],
  ['ABUK', 'أبو قير للأسمدة', 'Abou Kir Fertilizers', 'Process Industries', 'Chemicals: Agricultural', 41.8, 42.3],
  ['FWRY', 'فوري', 'Fawry for Banking Technology', 'Technology Services', 'Packaged Software', 12.9, 12.6],
  ['ETEL', 'المصرية للاتصالات', 'Telecom Egypt', 'Communications', 'Major Telecommunications', 38.5, 39.4],
  ['HRHO', 'إي إف جي القابضة', 'EFG Holding', 'Finance', 'Investment Banks/Brokers', 24.9, 25.3],
  ['SWDY', 'السويدي إليكتريك', 'Elsewedy Electric', 'Producer Manufacturing', 'Electrical Products', 71.0, 69.8],
  ['EAST', 'الشرقية للدخان', 'Eastern Company', 'Consumer Non-Durables', 'Tobacco', 30.2, 30.2],
  ['ORAS', 'أوراسكوم كونستراكشون', 'Orascom Construction', 'Industrial Services', 'Engineering & Construction', 320.0, 327.5],
  ['EFIH', 'إي فاينانس', 'e-finance for Digital and Financial Investments', 'Technology Services', 'Information Technology Services', 22.4, 21.9],
  ['JUFO', 'جهينة', 'Juhayna Food Industries', 'Consumer Non-Durables', 'Food: Meat/Fish/Dairy', 18.6, 19.1],
  ['ESRS', 'حديد عز', 'Ezz Steel', 'Non-Energy Minerals', 'Steel', 101.5, 99.6],
];
/** [benchmark, previous, now] — invented values. */
const INDICES: readonly [string, number, number][] = [
  ['EGX30', 50120, 50480],
  ['EGX70EWI', 16410, 16380],
  ['EGX100EWI', 21950, 22010],
  ['EGX30CAPPED', 61900, 62310],
];

export async function seedDemoMarket(db: Database): Promise<void> {
  const { rows } = await db.query<{ today: string; yesterday: string }>(
    `SELECT (now() AT TIME ZONE 'Africa/Cairo')::date::text AS today, ((now() AT TIME ZONE 'Africa/Cairo')::date - 1)::text AS yesterday`,
  );
  const { today, yesterday } = rows[0]!;
  for (const [symbol, ar, en, sector, industry, before, now] of STOCKS) {
    await db.query(
      `INSERT INTO market_securities (exchange, symbol, name_ar, name_en, sector, industry, currency, provider, active, verified_at, history_loaded_at)
       VALUES ('EGX', $1, $2, $3, $4, $5, 'EGP', 'tradingview', true, now(), now())`,
      [symbol, ar, en, sector, industry],
    );
    await db.query(`INSERT INTO stock_quotes (kind, symbol, market_date, price, open, high, low, volume, source, backfill) VALUES ('stock', $1, $2, $3, $3, $3, $3, 1250000, 'StockAnalysis', true)`, [symbol, yesterday, before]);
    await db.query(`INSERT INTO stock_quotes (kind, symbol, market_date, reading_time, price, source) VALUES ('stock', $1, $2, '12:45', $3, 'TradingView')`, [symbol, today, now]);
  }
  for (const [benchmark, before, now] of INDICES) {
    await db.query(`INSERT INTO stock_quotes (kind, symbol, market_date, price, source) VALUES ('index', $1, $2, $3, 'TradingView')`, [benchmark, yesterday, before]);
    await db.query(`INSERT INTO stock_quotes (kind, symbol, market_date, reading_time, price, source) VALUES ('index', $1, $2, '12:45', $3, 'TradingView')`, [benchmark, today, now]);
  }
}
