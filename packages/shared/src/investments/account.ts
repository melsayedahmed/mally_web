/**
 * The stock-market account as one whole — where every pound is: cash,
 * money held for subscriptions, stocks and savings clouds are allocations of
 * the same capital, never separate sources of money.
 *
 *   total value      = cash + reserved + stocks + clouds
 *   net contributed  = capital deposits − capital withdrawals
 *                      + cloud deposits from outside the account − cloud withdrawals to outside it
 *   performance      = total value − net contributed
 *
 * - cash: the portfolio's cash, free for new purchases and cloud deposits
 *   (there are no pending orders, so available = unallocated cash).
 * - reserved: paid for subscriptions (IPOs, rights) and not yet shares, kept
 *   charges or refunds — committed, not available.
 * - stocks: open holdings at their latest price (unpriced ones at cost); in
 *   manual valuation mode, the valuation's part beyond cash and reserved.
 * - clouds: each cloud's actual balance — deposits − withdrawals + returns
 *   recorded as received. The app's simulated (estimated) return is shown
 *   apart and never counted, as on the main dashboard.
 * - A move between cash and a cloud changes neither total value nor net
 *   contributed; a deposit from outside the account (or a personal wallet)
 *   straight into a cloud is new capital, a withdrawal to outside returns it.
 * Market moves and recorded returns show in performance, never as missing cash.
 */
import { Money, type MoneyString, toPercentString } from '../money';
import type { PortfolioFigures } from './engine';

export interface CloudAccountPart {
  count: number;
  /** Σ actual balances (simulated return excluded). */
  value: MoneyString;
  /** Σ simulated return accrued into the balances (an estimate; not in value). */
  estimatedReturns: MoneyString;
  /** Deposits from outside the account − withdrawals to outside it (portfolio-cash transfers excluded). */
  externalNet: MoneyString;
}

export interface InvestmentAccountFigures {
  cash: MoneyString;
  reserved: MoneyString;
  /** Null while the portfolio has no value (manual mode before a valuation). */
  stocks: MoneyString | null;
  clouds: MoneyString;
  cloudCount: number;
  cloudsEstimatedReturns: MoneyString;
  total: MoneyString | null;
  netContributed: MoneyString;
  /** Capital put in: deposits + cloud deposits from outside the account, net of what came back from clouds to outside (never below deposits). */
  capitalIn: MoneyString;
  performance: MoneyString | null;
  /** performance ÷ capital put in (deposits + outside cloud deposits), simple — not annualised or time-weighted. */
  performancePercent: string | null;
}

export const NO_CLOUDS: CloudAccountPart = { count: 0, value: '0.00', estimatedReturns: '0.00', externalNet: '0.00' };

export function investmentAccount(f: PortfolioFigures, clouds: CloudAccountPart = NO_CLOUDS): InvestmentAccountFigures {
  const cash = Money.of(f.cash);
  const reserved = Money.of(f.subscriptionFunds);
  const cloudValue = Money.of(clouds.value);
  const netContributed = Money.of(f.contributions).minus(f.withdrawals).plus(clouds.externalNet);
  const total = f.value === null ? null : Money.of(f.value).plus(cloudValue);
  const performance = total ? total.minus(netContributed) : null;
  const putIn = Money.of(f.contributions).plus(Money.max(Money.of(clouds.externalNet), Money.zero()));
  return {
    cash: cash.toString(),
    reserved: reserved.toString(),
    stocks: f.value === null ? null : Money.of(f.value).minus(cash).minus(reserved).toString(),
    clouds: cloudValue.toString(),
    cloudCount: clouds.count,
    cloudsEstimatedReturns: Money.of(clouds.estimatedReturns).toString(),
    total: total?.toString() ?? null,
    netContributed: netContributed.toString(),
    capitalIn: putIn.toString(),
    performance: performance?.toString() ?? null,
    performancePercent: performance ? toPercentString(performance.ratioTo(putIn)) : null,
  };
}

/** Sum of several accounts (portfolios without a value are left out of value-based figures, as in the overview). */
export function sumAccounts(list: readonly InvestmentAccountFigures[]): InvestmentAccountFigures & { unvalued: number } {
  const valued = list.filter((a) => a.total !== null);
  const sum = (items: readonly InvestmentAccountFigures[], pick: (a: InvestmentAccountFigures) => string | null) => Money.sum(items.map(pick).filter((v): v is string => v !== null));
  const performance = sum(valued, (a) => a.performance);
  const netContributed = sum(list, (a) => a.netContributed);
  return {
    cash: sum(list, (a) => a.cash).toString(),
    reserved: sum(list, (a) => a.reserved).toString(),
    stocks: sum(valued, (a) => a.stocks).toString(),
    clouds: sum(list, (a) => a.clouds).toString(),
    cloudCount: list.reduce((n, a) => n + a.cloudCount, 0),
    cloudsEstimatedReturns: sum(list, (a) => a.cloudsEstimatedReturns).toString(),
    total: valued.length ? sum(valued, (a) => a.total).toString() : list.length ? null : '0.00',
    netContributed: netContributed.toString(),
    capitalIn: sum(list, (a) => a.capitalIn).toString(),
    performance: valued.length ? performance.toString() : null,
    performancePercent: valued.length ? toPercentString(performance.ratioTo(sum(valued, (a) => a.capitalIn))) : null,
    unvalued: list.length - valued.length,
  };
}
