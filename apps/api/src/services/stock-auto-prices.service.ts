/**
 * After a fetch of the automatic EGX prices (0145): every account that holds a listed stock gets its copy at once,
 * and its price alerts, pending-order alerts and decisions (targets, stops) are checked against the new prices — so a
 * target reached during the session is notified during the session, not when the app is next opened. Each account in
 * its own scope; one that fails does not stop the others.
 */
import type { IsoDate } from '@pfm/shared';
import type { Database } from '../db/client';
import { runAsTenant } from '../db/tenant';
import type { MarketData } from '../market-data/provider';
import { syncAutoStockPrices } from '../repositories/stock-auto-prices.repo';
import { monitorDecisions } from './investment-decisions.service';
import { evaluateAlerts } from './investments.service';

export interface HoldersSync {
  /** Accounts that hold a listed stock. */
  accounts: number;
  /** Stocks that got a new automatic price. */
  stocks: number;
  /** Alerts and decision notices created. */
  notices: number;
  /** Accounts with a new notice (their devices are woken). */
  notified: number[];
  failed: number;
}

export async function syncAllHolders(db: Database, market: MarketData, today: IsoDate, onError?: (userId: number, err: unknown) => void): Promise<HoldersSync> {
  const out: HoldersSync = { accounts: 0, stocks: 0, notices: 0, notified: [], failed: 0 };
  const { rows } = await db.query<{ user_id: number }>(
    `SELECT DISTINCT a.user_id FROM investment_assets a JOIN investment_portfolios p ON p.id = a.portfolio_id
      WHERE p.status = 'active' AND a.symbol IS NOT NULL AND a.asset_type IN ('stock', 'etf') ORDER BY a.user_id`,
  );
  for (const { user_id } of rows) {
    out.accounts++;
    try {
      const r = await runAsTenant(db, user_id, async (t) => {
        const assetIds = await syncAutoStockPrices(t, today);
        if (!assetIds.length) return { stocks: 0, notices: 0 };
        const alerts = await evaluateAlerts(t, market, today, assetIds);
        const { rows: portfolios } = await t.query<{ portfolio_id: number }>(
          `SELECT DISTINCT a.portfolio_id FROM investment_assets a JOIN investment_portfolios p ON p.id = a.portfolio_id
            WHERE a.id = ANY($1::int[]) AND p.status = 'active' ORDER BY a.portfolio_id`,
          [assetIds],
        );
        let notices = alerts.triggered;
        for (const p of portfolios) notices += (await monitorDecisions(t, market, p.portfolio_id, today)).notified;
        return { stocks: assetIds.length, notices };
      });
      out.stocks += r.stocks;
      out.notices += r.notices;
      if (r.notices) out.notified.push(user_id);
    } catch (err) {
      out.failed++;
      onError?.(user_id, err);
    }
  }
  return out;
}
