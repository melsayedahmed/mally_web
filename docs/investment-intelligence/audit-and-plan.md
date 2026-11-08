# Investment Intelligence: audit, integration map and plan

Date: 2026-11-07. Scope: the investment-related modules only. Nothing here touches production.

## 1. Audit of what already exists

The EGX module is already deep, so most of this project is adding to it rather than building it.

| Area | Existing pieces | Reuse |
| --- | --- | --- |
| Holdings, cost, realized and unrealized results | `investment_portfolios`, `investment_assets`, `investment_transactions`; weighted average cost replayed in `packages/shared/src/investments/engine.ts`. Quantities and cost are derived, never stored | As is. This stays the only source of truth |
| Cash and targets | `PortfolioFigures.cash`, `investment_goals`, rebalance plans, concentration limits | As is |
| Prices | `investment_prices` (manual), `market_quotes` (provider, data type, market time, fetch time), one quote per stock and day; stale rules in `resolvePrice` | Extend |
| Provider gate | `apps/api/src/market-data/`: provider interface, licence confirmation before any call, one adapter (EODHD, paid, tested only with mocks) | Add adapters behind it |
| Wallets | Only linked deposits and withdrawals reach `wallet_movements`. Buys and sells move portfolio cash only | As is. This already prevents double counting |
| Reports and net worth | `dashboard.service`, `engine/monthly-report.ts` include stocks and clouds from the stock page's figures. Financial reports show funding and returns as their own cash-flow lines, never as income or expense. Unrealized results are not in reports yet | As is |
| Gold and silver | `gold_transactions`, one `metal` field, separate pricing and valuation, `gold.getOverview(q, metal)` | Read only, shown separately |
| Isolation | Row Level Security on every user table, same-user composite keys, `tenantDb` in routes | As is |
| Notifications | `notifications` with dedupe keys and preferences; `notify_investment_alert()` | As is |
| Alerts | `investment_alerts` (above, below, % change), one-shot, armed, `evaluateAllAlerts` in the daily job | Extend for trailing stops |
| Jobs | `/api/internal/daily-jobs`, Vercel Cron at 05:00 UTC, `job_runs`, `CRON_SECRET` | Extend |
| XP | One ledger (`xp_transactions`, `award_xp()`), daily keys, `stock_points_ledger`, `daily_stock_prices` rule | As is |
| AI | `ai.service`: per-account opt-in, token budget, Gemini / Anthropic / OpenAI; `AI_BASE_URL` allows a localhost model server | Extend with a stock context |
| News | `market_news`, licensed-source gate, headlines only | Extend with manual disclosures |
| Interface | Section nav, portfolio tabs, `t()` with `en.ts`, RTL by default | As is |

## 2. Integration map

```
Existing records (single source of truth)
  investment_* tables · market_quotes · gold_transactions · investment_alerts
        │  read only, in the user's Row Level Security scope
        ▼
Existing calculations
  replayInvestments · loadComputed · overviewWith · concentrationReport · priceAdjustment
        │
        ▼
NEW  packages/shared/src/investments/intelligence.ts   (pure functions)
  price provenance · indicators · evidence · findings · proposal impact
        │
        ▼
NEW  apps/api/src/services/investment-intelligence.service.ts + routes
  GET /api/investments/intelligence
  GET /api/investments/portfolios/:id/intelligence
  GET /api/investments/portfolios/:id/intelligence/proposal
  GET /api/investments/assets/:id/intelligence
        │
        ▼
NEW  /investments/intelligence  (in the existing section nav, Arabic and English)

Later phases plug in here, each using what exists:
  provider adapters → market-data/provider.ts      alerts → notify_investment_alert()
  scheduled work    → daily-jobs + job_runs        copilot → ai.service
```

## 3. Conflicts and missing capabilities

1. **No usable free price feed was confirmed (section 4).** Manual prices remain the default. This blocks automatic refresh, not the analysis.
2. **The five-minute schedule does not fit the hosting.** The only job runs once a day on Vercel Cron, with a 60-second function limit. Frequent runs need a paid Vercel plan or an outside scheduler, so they need your approval. They are also pointless until a feed exists.
3. **High and low prices are not stored.** Volume is kept only inside a quote's `metadata`, and manual prices have neither. RSI, MACD and support / resistance work today. OBV and volume spikes need a provider. MFI needs a migration and a provider that supplies a daily high and low.
4. **One quote per stock per day.** Intraday refreshes overwrite the day's row, so intraday signals have no history.
5. **Freshness.** Decided: calculated when read. Source, source time and fetch time stay stored, and stale data is never classified as live.
6. **No trailing stop.** Alerts have no such condition, which needs a migration. Proposed in [risk-exit-plan.md](risk-exit-plan.md).
7. **Local AI cannot run in production.** Vercel cannot reach a model on this machine, so local AI works for local use only. Also, `AI_PROVIDER` currently requires a key even for a local server.
8. **Backtesting needs dense history.** Sparse manual prices cannot support it honestly; the indicators already refuse them.
9. **Existing XP on reads.** Several analysis pages record `recordInteraction` when opened, which conflicts with the XP decision in section 6. The new pages do not. The existing routes are unchanged, pending your decision in [risk-exit-plan.md](risk-exit-plan.md).
10. **Guide coverage.** Resolved: the route has its topic and screenshots, and the limit is back to 18.
11. **Expired test dates.** Resolved for the four failing tests, which now use the real date. `multi-currency.test.ts` still hard-codes `2026-12-01` and will fail the same way from 2 December 2026.

## 4. Free data sources, tested 2026-11-07

Each was checked with single requests only; nothing was scraped. This is not legal advice.

| Source | What I found | Verdict |
| --- | --- | --- |
| Official EGX site | `robots.txt`, home and disclaimer pages all reset the connection, from this machine and from the fetch service | **Unverified.** Terms and any feed are unknown. Check in a browser, or ask EGX in writing |
| DirectFN | Sells a subscription advertising real-time data. Its subscriber terms prohibit retransmitting or reprocessing the information. No public delayed offer found | **Not usable** without an agreement |
| Mubasher (related public site) | States data is delayed 15 minutes during sessions. Terms allow downloads for personal use and require permission for commercial use. No mention of automated access | **Not usable** for automated collection without written permission |
| egxpy | `egxpy/download.py` imports `tvDatafeed`, the unofficial TradingView route. The documented site and `egxlytics/egxpy` return 404; code read from the `mmabas77/egxpy` copy | **Rejected** by your rule against undocumented TradingView access |
| Borsa (self-hosted) | MIT, last push 2026-05-26. Providers: Alpha Vantage and Finnhub (your own keys), Yahoo via yfinance (off by default, unofficial). Its README says it is "software, not a market-data license". TradingView is not used | **Best candidate to try, not proven.** EGX coverage on free tiers needs keys to test. Needs Docker or Python hosting, so not on Vercel. Not run |
| EGXAPI | `api.egxapi.com` returned HTTP 530 while its status page says all systems are operational. Names no data source or legal entity. Calls itself a developer preview. A keyword search of its legal page found no data licence statement; the page was not read in full | **Rejected for now:** unavailable and unverifiable |
| oanor EGX API (found while searching) | Free tier 12,200 calls a month, but its own docs name TradingView's public scanner as the source | **Rejected** for the same TradingView reason |
| EODHD (already integrated) | Paid; the adapter is tested only with mocks | **Clean route if you approve the cost** and confirm the licence covers your use |

**Decision (section 6):** test Borsa locally in isolation; manual entry stays the fallback. Showing data to other users of the app needs redistribution rights, whichever source is used.

Sources: [Borsa](https://github.com/7ashraf/borsa), [Borsa disclaimer](https://github.com/7ashraf/borsa/blob/main/DISCLAIMER.md), [egxpy copy](https://github.com/mmabas77/egxpy), [EGXAPI](https://egxapi-web.pages.dev/), [EGXAPI status](https://egxapi-web.pages.dev/status/), [oanor docs](https://oanor.com/api/egx-api/llms.txt), [Mubasher terms](https://english.mubasher.info/s/Terms), [DirectFN terms](https://www.directfn.com/ar/terms).

## 5. Implementation plan

| # | Task | Migration | Needs your decision |
| --- | --- | --- | --- |
| 1 | **Done:** Command Center, Portfolio Intelligence, Stock Deep Analysis, proposal impact, price provenance | No | |
| 2 | Add high, low and volume columns to quotes, once a source is shown to supply them. No quality status: freshness is calculated on read | Additive | After the Borsa test |
| 3 | Risk and Exit Manager: target return, loss limit and trailing stop through the existing alerts and notifications. Proposed in [risk-exit-plan.md](risk-exit-plan.md) | Yes, not yet run | Awaiting your review |
| 4 | Manual disclosures in `market_news`, so news works without a feed | Additive | |
| 5 | Scanner over stocks you hold or watch, using stored prices | No | |
| 6 | Copilot: add a stock context to `ai.service`, including stocks not held, with evidence and uncertainty required | No | Which AI provider |
| 7 | Strategy Lab: backtest on stored history, refusing sparse data | No | Needs task 9 data |
| 8 | Intelligence Settings | Additive | |
| 9 | Provider adapter behind the licence gate, and a more frequent scheduler | No | **Source, licence and any cost** |
| 10 | XP rules for intelligence actions, if any | Additive | Only explicit, deliberate actions |
| 11 | **Done for phase 1:** guide topic and screenshots. Repeat for each later section | No | |

## 6. Your decisions (2026-11-07)

1. **Price source:** test Borsa locally in an isolated environment first. Do not assume its data is free for redistribution. It stays out of the multi-user experience until licensing, terms, reliability and rate limits are verified. Manual entry remains the fallback.
2. **Freshness:** calculated when read. Original source and fetch timestamps stay stored. Stale data is never classified as live.
3. **XP:** opening pages, viewing stocks, refreshing prices and automated background analysis earn nothing. Only explicitly defined, deliberate actions may earn rewards, with idempotency and daily limits.
4. **Scanner XP (later the same day):** cancelled. Scanner actions earn no XP for now, and the existing global XP system stays exactly as it is.
