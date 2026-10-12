/**
 * Migration 0038 on a database that already holds accounts and money: every
 * user, record and wallet balance is exactly what it was before.
 */
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { runMigrations } from '../src/db/migrate';
import { migrations } from '../src/db/migrations';
import { TEST_PASSWORD, openTestDatabase, testPhone } from './helpers';

describe('migration 0038_investments', () => {
  it('preserves existing users, records and wallet balances', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0038'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const call = async (cookie: string, method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const w1 = (await call(cookie, 'POST', '/api/wallets', { name: 'محفظة اختبار أ', type: 'cash', openingBalance: '5000', openingDate: '2026-01-01' })).body.data.id;
    const w2 = (await call(cookie, 'POST', '/api/wallets', { name: 'محفظة اختبار ب', type: 'bank', openingBalance: '20000', openingDate: '2026-01-01' })).body.data.id;
    const cat = (await call(cookie, 'GET', '/api/categories')).body.data[0].id;
    const src = (await call(cookie, 'GET', '/api/income-sources')).body.data[0].id;
    expect((await call(cookie, 'POST', '/api/expenses', { date: '2026-03-01', amount: '250.50', categoryId: cat, walletId: w1 })).status).toBe(201);
    expect((await call(cookie, 'POST', '/api/income', { date: '2026-03-02', amount: '9000', incomeSourceId: src, walletId: w2 })).status).toBe(201);
    expect((await call(cookie, 'POST', '/api/transfers', { date: '2026-03-03', amount: '1000', fromWalletId: w2, toWalletId: w1 })).status).toBe(201);

    const state = async () => {
      const wallets = (await call(cookie, 'GET', '/api/wallets')).body.data.map((w: { id: number; balance: { balance: string } }) => [w.id, w.balance.balance]);
      const { rows } = await db.query<{ t: string; n: number }>(
        `SELECT 'users' AS t, count(*)::int AS n FROM users UNION ALL SELECT 'expenses', count(*)::int FROM expense_transactions
         UNION ALL SELECT 'income', count(*)::int FROM income_transactions UNION ALL SELECT 'transfers', count(*)::int FROM wallet_transfers
         UNION ALL SELECT 'movements', count(*)::int FROM wallet_movements`,
      );
      return { wallets, counts: rows };
    };
    const before = await state();
    expect(before.wallets).toEqual(expect.arrayContaining([[w1, '5749.50'], [w2, '28000.00']]));

    const result = await runMigrations(db);
    expect(result.applied).toEqual(['0038_investments', '0039_investment_alerts', '0040_investment_insights']);
    expect(await state()).toEqual(before);
    // The new module starts empty for existing accounts.
    expect((await call(cookie, 'GET', '/api/investments')).body.data.portfolios).toEqual([]);
    await app.close();
    await db.close();
  });
});

describe('migration 0039_investment_alerts', () => {
  it('keeps every existing portfolio, transaction, price and figure; adds the default threshold and empty alerts', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0039'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm39@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const uid = (await db.query<{ id: number }>(`SELECT id FROM users WHERE email = 'm39@example.com'`)).rows[0]!.id;
    // Data recorded before 0039 (written directly: this build's API already expects the new column).
    const p = (await db.query<{ id: number }>(`INSERT INTO investment_portfolios (user_id, name) VALUES ($1, 'محفظة قبل التحديث') RETURNING id`, [uid])).rows[0]!.id;
    const a = (await db.query<{ id: number }>(`INSERT INTO investment_assets (user_id, portfolio_id, name, symbol) VALUES ($1, $2, 'سهم تجريبي', 'TSTM') RETURNING id`, [uid, p])).rows[0]!.id;
    await db.query(`INSERT INTO investment_transactions (user_id, portfolio_id, type, trade_date, gross_amount, net_amount) VALUES ($1, $2, 'deposit', '2026-01-01', 10000, 10000)`, [uid, p]);
    await db.query(
      `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, fees, net_amount) VALUES ($1, $2, $3, 'buy', '2026-01-02', 100, 50, 5000, 10, 5010)`,
      [uid, p, a],
    );
    await db.query(
      `INSERT INTO investment_transactions (user_id, portfolio_id, asset_id, type, trade_date, quantity, unit_price, gross_amount, fees, net_amount) VALUES ($1, $2, $3, 'sell', '2026-02-01', 40, 60, 2400, 4, 2396)`,
      [uid, p, a],
    );
    await db.query(`INSERT INTO investment_prices (user_id, asset_id, price, price_date) VALUES ($1, $2, 55, '2026-03-01')`, [uid, a]);
    const counts = async () =>
      (
        await db.query<{ t: string; n: number }>(
          `SELECT 'p' AS t, count(*)::int AS n FROM investment_portfolios UNION ALL SELECT 'a', count(*)::int FROM investment_assets
           UNION ALL SELECT 't', count(*)::int FROM investment_transactions UNION ALL SELECT 'pr', count(*)::int FROM investment_prices
           UNION ALL SELECT 'm', count(*)::int FROM wallet_movements`,
        )
      ).rows;
    const before = await counts();

    expect((await runMigrations(db)).applied).toEqual(['0039_investment_alerts', '0040_investment_insights']);
    expect(await counts()).toEqual(before);
    const res = await app.inject({ method: 'GET', url: `/api/investments/portfolios/${p}`, headers: { cookie } });
    const d = res.json().data;
    expect(d.portfolio.concentrationLimit).toBe('25.00');
    // 60 shares left at 50.10 each (5,010 × 60/100 = 3,006); sold 40 for 2,396 net against 2,004 cost.
    expect(d.figures).toMatchObject({ cash: '7386.00', costBasis: '3006.00', realized: '392.00', holdingsValue: '3300.00', unrealized: '294.00', value: '10686.00', totalReturn: '686.00' });
    expect(d.sales).toEqual([expect.objectContaining({ quantity: '40', costOfSold: '2004.00', proceeds: '2396.00', realized: '392.00' })]);
    expect((await app.inject({ method: 'GET', url: '/api/investments/alerts', headers: { cookie } })).json().data).toEqual([]);
    await app.close();
    await db.close();
  });
});

describe('migration 0040_investment_insights', () => {
  it('changes no existing row: figures, dividends, alerts and wallets stay; the new tables start empty', async () => {
    const db = await openTestDatabase();
    await runMigrations(db, migrations.filter((m) => m.id < '0040'));
    const app = await buildApp({ db, failureDelayMs: 0, adminCacheMs: 0 });
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'm40@example.com', phone: testPhone(), password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD } });
    const cookie = String(reg.headers['set-cookie']).split(';')[0]!;
    const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    // Recorded through the API as it was before this migration.
    const p = (await call('POST', '/api/investments/portfolios', { name: 'قبل 0040', initialDate: '2026-01-01', initialCapital: '10000' })).body.data.portfolio.id;
    const a = (await call('POST', `/api/investments/portfolios/${p}/assets`, { name: 'سهم', symbol: 'TSTN' })).body.data.assetId;
    expect((await call('POST', `/api/investments/portfolios/${p}/transactions`, { type: 'buy', tradeDate: '2026-01-02', assetId: a, quantity: '100', unitPrice: '50', fees: '10' })).status).toBe(201);
    expect((await call('POST', `/api/investments/portfolios/${p}/transactions`, { type: 'dividend', tradeDate: '2026-02-01', assetId: a, amount: '300', taxes: '30' })).status).toBe(201);
    expect((await call('PUT', `/api/investments/assets/${a}/price`, { price: '60', priceDate: '2026-03-01' })).status).toBe(200);
    expect((await call('POST', '/api/investments/alerts', { assetId: a, condition: 'price_above', targetPrice: '70' })).status).toBe(201);
    const figures = (await call('GET', `/api/investments/portfolios/${p}`)).body.data.figures;
    const counts = async () =>
      (
        await db.query<{ t: string; n: number }>(
          `SELECT 'p' AS t, count(*)::int AS n FROM investment_portfolios UNION ALL SELECT 'a', count(*)::int FROM investment_assets
           UNION ALL SELECT 't', count(*)::int FROM investment_transactions UNION ALL SELECT 'pr', count(*)::int FROM investment_prices
           UNION ALL SELECT 'al', count(*)::int FROM investment_alerts UNION ALL SELECT 'r', count(*)::int FROM market_data_runs
           UNION ALL SELECT 'm', count(*)::int FROM wallet_movements`,
        )
      ).rows;
    const before = await counts();

    expect((await runMigrations(db)).applied).toEqual(['0040_investment_insights']);
    expect(await counts()).toEqual(before);
    expect((await call('GET', `/api/investments/portfolios/${p}`)).body.data.figures).toEqual(figures);
    // The dividend recorded before is listed as received (no record needed) and counted once.
    const div = (await call('GET', `/api/investments/portfolios/${p}/dividends`)).body.data;
    expect(div).toMatchObject({ records: [], figuresDividends: '270.00', summary: { received: { net: '270.00', count: 1 } } });
    for (const t of ['investment_dividends', 'investment_journal_entries', 'investment_scenarios', 'investment_rebalance_plans', 'market_benchmark_closes', 'market_news']) {
      expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n, t).toBe(0);
    }
    await db.query(`INSERT INTO market_data_runs (provider, kind, status, started_at) VALUES ('mock', 'news', 'ok', now())`);
    await app.close();
    await db.close();
  });
});
