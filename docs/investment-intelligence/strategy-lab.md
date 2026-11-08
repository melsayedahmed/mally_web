# Strategy Lab & Historical Backtesting (Step G)

**Status:** built 2026-11-08, local development only, uncommitted.
- Migrations `0098_price_history` and `0099_strategy_lab` are applied to the **local** database only. Their SQL is byte-identical to the design in `strategy-lab-proposal.md` (B1, B2, revision 3).
- Backup taken first: `apps/api/data/pfm.backup-before-step-g-20261108-005047`.
- Page: `/investments/intelligence/strategy-lab` (tabs `?tab=data|strategies|experiments`).

The design (CSV specification, identity, sources, corrections, price basis, schema, reproducibility, retention) is `strategy-lab-proposal.md`. This page records what was built and the decisions that proposal left to the engine design (its part C).

## 1. What was built

| Area | Where |
|---|---|
| CSV reading and validation (pure) | `packages/shared/src/strategy-lab/csv.ts` |
| Identity, series resolution, coverage, differences, corporate-action restatement (pure) | `packages/shared/src/strategy-lab/series.ts` |
| Strategy definition v1 and run assumptions (zod) | `packages/shared/src/strategy-lab/strategy.ts` |
| Backtest engine 1.0.0, canonical JSON, data fingerprint text (pure) | `packages/shared/src/strategy-lab/backtest.ts` |
| API contract | `packages/shared/src/strategy-lab/api.ts` |
| Indicator series (RSI, EMA, MACD, SMA) | `packages/shared/src/investments/intelligence.ts`: `rsi()`, `macd()` and `sma()` now read the last value of the same series functions, so Stock Deep Analysis and the backtest share one implementation (a test checks every day matches). |
| Service and routes | `apps/api/src/services/strategy-lab.service.ts`, `apps/api/src/routes/strategy-lab.routes.ts` |
| Existing import history | `GET /api/imports` lists price imports (dataset `price_history`); `POST /api/imports/:id/undo` on one goes through the Strategy Lab undo (bars removed, refused while an experiment uses it). |
| Web | `apps/web/src/pages/IntelligenceStrategyLabPage.tsx`, `apps/web/src/features/strategy-lab/*` |

## 2. API (all signed in, Row Level Security, no XP / interaction / notification)

| Method and path | Purpose |
|---|---|
| `GET/POST /api/strategy-lab/sources`, `PUT/DELETE …/sources/:id` | Price sources (archive via `archived`; delete only when unused) |
| `GET /api/strategy-lab/instruments`, `DELETE …/instruments/:id`, `GET …/instruments/:id/series?sourceId=` | Stocks with their per-source series; one resolved series with coverage |
| `POST /api/strategy-lab/imports/preview?fileName=&sourceId=&adjustment=&dateFormat=&symbol=&priceIsClose=` (body: file bytes) | Preview; writes nothing |
| `POST /api/strategy-lab/imports` (JSON: file base64, decisions per symbol, mode, `requestId`) | Re-reads the file and imports in one transaction; a repeated `requestId` returns the first import |
| `GET /api/strategy-lab/imports`, `POST …/imports/:id/undo` | History (with the experiments that use each import); undo |
| `GET/POST /api/strategy-lab/strategies`, `PUT/DELETE …/:id`, `POST …/:id/archive` | Strategies; a changed rule increments `revision` |
| `POST /api/strategy-lab/experiments` | Runs and saves (201), or `{status: 'insufficient_data', detail}` (200, nothing saved) |
| `GET …/experiments`, `GET …/experiments/:id`, `PATCH …/:id` (name, notes), `DELETE …/:id` | Saved experiments |
| `POST …/experiments/:id/verify` | Re-run on the stored inputs; compares the three seals |
| `GET …/experiments/compare?ids=1,2` | Side by side, with what differs (`source`, `period`, `price_basis`, `assumptions`, `instruments`, `engine`) |

## 3. Engine decisions (proposal part C)

**Strategy definition v1:**
- Entry: 1–5 conditions, all must hold on a day's close.
- Exit: 0–5 conditions, any one; plus an optional stop-loss %, take-profit % and maximum holding days. At least one way out is required.
- Conditions (close only), using the existing indicator functions:
  - RSI below / above
  - MACD crosses / is above / below its signal
  - close above / below / crossing the simple average
  - close above / below the exponential average
  - short average crossing the long one
  - close above the highest / below the lowest close of the previous N days
- Not offered, listed with the reason: ATR, stochastic, high/low levels (need high/low); OBV, volume spike, liquidity filter (need volume); MFI (needs all three). Nothing is approximated.

**Execution (data rules version 1):**
- Signals are read on day *t*'s close from bars up to *t* only. Orders fill at that stock's next bar: its open, or its close when the bar has no open (the result says so). Never the same bar.
- Indicators restart after a gap of more than 5 trading days. A buy whose next bar is after such a gap is cancelled; a sell fills at the next available bar. No fill on a day without a bar. A held stock is valued at its last close (the equity point is marked stale).
- Stop-loss and take-profit are checked on closes (no intraday data); the exit fills at the next bar. Exit priority when several apply: stop-loss, take-profit, exit condition, holding time.
- Delisted stock: sold at its last close on or before the delisting date. Data ending early without a delisting date: sold at its last close at the end ("data ended"). Open positions on the last day: sold at their last close ("end of period").
- Stocks are processed in symbol order; sells before buys; slots go to signals in symbol order (skipped ones are listed as `max_positions`).

**Costs and sizing:**
- Commission per order = max(minimum, value × percent). Slippage worsens every fill price by its percent.
- Whole shares; the largest quantity whose value plus commission fits the budget.
- Sizing options:
  - equal slots (equity at the signal ÷ maximum positions)
  - a fixed amount
  - a percent of equity
- Money rounds to 2 decimals and prices to 4 (half-up), using decimal arithmetic.

**Price basis:**
- `source_adjusted` series are used as given.
- `as_traded_app_adjusted` series are restated with the splits and bonus issues recorded on your investment stocks with the same symbol, inside the stock's listing period (adjustment rule 1). The factors used are stored with the experiment.
- A series of the other basis is excluded and listed. A daily move over 30% with no recorded action excludes the stock (default) or keeps it with a warning.

**Results:**
- Initial and final capital, net profit, net return
- Trades, winners, losers, win rate, average profit, win and loss
- Largest win and loss, profit factor, total commissions
- Maximum drawdown with its dates, exposure
- Equity curve, trade list, skipped signals, per-stock coverage, exclusions, adjustments, limitations

A metric without data (for example the win rate with no trades) is `null`, shown as "not available". Sharpe and beta are listed as not offered. The benchmark is a buy-and-hold return of an imported series from the same source and basis (for example an EGX30 file), shown only when it covers both ends of the period.

**Insufficient data:** when no chosen stock has two bars in the period and a readable entry signal, nothing is saved, and the reasons are returned.

**Reproducibility:**
- What is stored:
  - `input_hash` covers the canonical JSON of the strategy copy, revision, source, stock snapshot, period, assumptions, calendar, adjustments, basis, versions and import ids.
  - `data_fingerprint` covers the resolved raw bars, in stock then date order.
  - `result_hash` covers the canonical results.
- What a re-run does: `verify` re-resolves only the listed imports, applies the stored adjustments, and recomputes all three seals. It never overwrites the stored results.
- Version gate: engine versions that can re-run are listed in `RUNNABLE_ENGINE_VERSIONS`.

**Not built:** out-of-sample split (`split_date` stays empty), `provider` data source (no provider is configured), annualized return.

## 4. Verification (2026-11-08)

| Check | Result |
|---|---|
| Migration SQL vs proposal | Byte-identical (0098, 0099) |
| Rehearsal on a copy | Applied; Row Level Security and `tenant_isolation` on all 7 tables; grants as designed (bars and experiment results not updatable; names and notes are); another account sees 0 rows and can't insert for another; rollback (B5) returned to 97 migrations and 0 tables |
| Live local database | Applied with the migrate CLI, dev stopped; same checks; money and XP counts identical to the backup |
| Shared tests | `packages/shared/test/strategy-lab.test.ts`: 21 |
| API tests | `apps/api/test/strategy-lab.test.ts`: 8 (import, duplicates, corrections, basis, delisted/ISIN, experiment lifecycle and reproducibility, comparison and insufficient data, isolation) |
| UI tests | `apps/web/test/strategy-lab-ui.test.ts`: 6 (Arabic and English) |
| Browser, throwaway stack | Full flow in Arabic and English: 44/44 checks, including no sideways scroll at 390 and 1280 px, no page errors and no XP change |

## 5. Data today

The local database has no imported prices (only 5 manual prices). A meaningful backtest needs a real daily CSV from a source you trust, for example an EGX daily bulletin export or a broker's history export. Until one is imported, the page shows its empty states and runs are refused for lack of data; no sample prices are used.
