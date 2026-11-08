# Step H: Portfolio Intelligence, Phase 0 audit

**Status:** audit written 2026-11-07; H1–H4 implemented 2026-11-07/08 (section 10). No migration, no data change.

**Approved scope:**
- its own page at `/investments/intelligence/portfolios/:id`, with a portfolio picker
- Proposed Buy Impact on that page
- holdings, allocation and concentration
- findings and risk insights
- price provenance and freshness
- performance metrics only where the data supports them, with clear "unavailable / insufficient data" states
- reuse of existing services and calculations, nothing duplicated

## 1. What exists today

**The roadmap row is out of date.** `navigation-roadmap.md` lists Portfolio Intelligence as "Partial", but the route, the picker and the proposal panel are already in place:

| Scope item | Today | Where |
|---|---|---|
| Own page on `/investments/intelligence/portfolios/:id` | **Exists** | `apps/web/src/App.tsx:204` → `pages/IntelligencePortfolioPage.tsx`. Old `?portfolio=` links forward to it (`legacyIntelligencePath`). |
| Portfolio picker | **Exists** (only when there are 2+ portfolios) | `IntelligencePortfolioPage.tsx` (select from the Command Center's list) |
| Proposed Buy Impact | **Exists on this page** | `ProposalPanel` / `ProposalResult` in `features/investments/intelligence.tsx`; API `GET /api/investments/portfolios/:id/intelligence/proposal` |
| Holdings | **Exists** (name, symbol, value, quantity, average cost, weight, unrealized, provenance line) | `PortfolioPanel` → `HoldingRow` |
| Allocation and concentration | **API only, not shown.** The response carries the full `ConcentrationReport` (items, largest, top 5, sectors, breaches, settings). The page shows only a holding's weight and breach findings. | `PortfolioIntelligence.concentration` |
| Findings | **Exists** (negative cash, unpriced, stale prices, stock and sector concentration) | `portfolioFindings()` in `packages/shared/src/investments/intelligence.ts` |
| Risk insights | **Elsewhere:** Risk & Exit (`/investments/intelligence/risk?portfolio=`) has the risk score, drawdown, volatility and liquidity. Not summarised on this page. | `riskReport()` in `investment-intelligence.service.ts` |
| Price provenance and freshness | Per-holding line exists. **Freshness counts are in the API but not shown.** | `ProvenanceLine`; `PortfolioIntelligence.freshness` |
| Performance metrics | **Not on this page.** A full service exists. | `performanceAnalysis()` in `investment-insights.service.ts` |
| Dividends, investment account, alerts, market status | **In the API, not shown** (except value, cash, realized and unrealized) | `PortfolioIntelligence.dividends / account / alerts / market` |
| Related verified news | Exists | `RelatedNewsPanel portfolioId` |

## 2. API endpoints (current)

| Endpoint | Records interactions? | Use on this page |
|---|---|---|
| `GET /api/investments/portfolios/:id/intelligence` | **No** | Main data (keep) |
| `GET /api/investments/portfolios/:id/intelligence/proposal` | No | Proposed buy (keep) |
| `GET /api/investments/portfolios/:id/intelligence/risk` | No | Risk summary source (reuse via service) |
| `GET /api/investments/intelligence` | No | Picker list (Command Center) |
| `GET /api/investments/portfolios/:id/analysis` | **Yes** (`performance_review`, `risk_review`, `volatility_review`, `benchmark_compare`) | **Must not be called** from this page. Call its service function `performanceAnalysis()` from the intelligence service instead, as `riskReport()` already does. |
| `GET /api/investments/portfolios/:id` | **Yes** (`holdings_review`) | Not called |
| `GET /api/investments/portfolios/:id/concentration` | **Yes** (`allocation_review`) | Not called; the same report is already in `/intelligence` |
| `GET /api/investments/portfolios/:id/dividends` | **Yes** (`dividend_history`) | Not called; totals are already in `/intelligence` |

The interactions are counted as stock-task progress and can lead to XP, so this page keeps using only routes that record nothing (the XP decision from Steps B–E).

## 3. Reuse, change, create

**Reuse as is:**
- `loadComputed`, `holdingsOf`, `provenanceOf`, `freshnessOf`, `portfolioFindings`
- the concentration report and its settings
- `performanceAnalysis()`: time-weighted return per period with availability reasons, EGX30 comparison, and volatility and maximum drawdown overall and per stock, with coverage
- `riskReport()` / `portfolioRiskScore()`
- the proposal service and panel
- the UI parts: `ProvenanceLine`, `Kpi`, `MoneyText`, `RelatedNewsPanel`, the Intelligence shell and navigation

**Change:**
- **API (`portfolioIntelligence`):** add one `performance` part built from `performanceAnalysis()` (no new calculation, no XP route), and optionally a compact `risk` summary (score and level) from the same inputs Risk & Exit uses. Additive to the response type.
- **Web:**
  - split `PortfolioPanel` into sections (B5)
  - show allocation (per stock and per sector, with "sector not set" counted), freshness counts, dividends and alerts
  - add a performance section with explicit unavailable states
  - always show the picker, as a disabled single option when there's only one portfolio, so the page looks the same either way
- **Docs:**
  - roadmap row 2 → "Done" with what it covers
  - the `intelligence-portfolio` guide topic, its screenshots and its review
- **Text:** English strings for the new labels.

**Create:**
- no new route, table or migration
- tests (B7)

## 4. Data actually available (local database, read on a copy)

| Item | Value |
|---|---|
| Portfolios | 2 (ids 1 and 34), one account |
| Stocks | 4. Portfolio 1 has 3, none with a symbol; portfolio 34 has 1 (TALM). |
| Manual prices | 5 in total: 1–2 per stock, all from 12–31 Oct 2026 |
| Provider prices / index (EGX30) closes | 0 / 0 (no provider configured) |
| Transactions | 12, none reversed: deposits, buys, a sell, a withdrawal, all 12–31 Oct 2026 |
| Saved valuations, dividends, corporate actions, alerts | 0 each |
| Sectors | The `sector` field exists on stocks (how many are set wasn't counted; the page will count "not set" explicitly) |
| Volume, high/low | None |

## 5. Metrics that can be stated correctly, and when

| Metric | Source | Shown only when | Expected with today's data |
|---|---|---|---|
| Value, cash, realized and unrealized P/L, dividends | Portfolio figures (same as the portfolio page) | Always (unpriced holdings valued at cost and labelled) | Available |
| Allocation by stock and sector, top 5, largest, limits | Concentration report | Priced holdings exist; a sector is shown only when set | Available (sectors may be "not set") |
| Freshness (live / current / aging / stale / unpriced) | `freshnessOf` | Always | Available (manual prices: aging or stale) |
| Findings | `portfolioFindings` | Always | Available |
| Time-weighted return per period (1M, 3M, 6M, YTD, 1Y…) | `performanceAnalysis().periods` | The period has a baseline valuation and an end valuation; otherwise its own reason | **Mostly unavailable:** history starts 12 Oct 2026, so only periods inside it can qualify |
| Benchmark difference vs EGX30 | `performanceAnalysis().periods[].benchmark` | EGX30 closes cover both ends (±7 days) | **Unavailable:** no index closes |
| Volatility (annualised) | `performanceAnalysis().risk.volatility` | At least 20 returns (`MIN_VOLATILITY_OBSERVATIONS`), regular spacing | **Unavailable:** too few prices |
| Maximum drawdown | `performanceAnalysis().risk.maxDrawdown` | Enough valuation points | **Unavailable or not meaningful:** 2 dates |
| Per-stock volatility / drawdown | `performanceAnalysis().stocks` | Same rules per stock | Unavailable |
| Risk score | `portfolioRiskScore` | Its own factor rules (each factor says when it's missing) | Partial: concentration factors yes; volatility, drawdown and liquidity missing |
| Liquidity (days to sell) | Risk report | Volume for every day in the window | **Unavailable:** no volume |
| Sharpe, beta, alpha | Not computed | Not offered | Not offered: no risk-free series, too few returns, no benchmark |

**Unavailable states:**
- Each one shows the reason the service already returns ("needs 20 returns, have 1", "no EGX30 closes", "no volume").
- No value is estimated, filled in or carried forward.
- The page links to where the data comes from: recording prices, or (later) a CSV import in Strategy Lab, which doesn't feed portfolio figures (see `strategy-lab-proposal.md` A11).

## 6. UI/UX outline (existing design system, Arabic/English, right-to-left/left-to-right)

1. **Header:**
   - portfolio picker (always visible; shows the name, disabled when there's only one)
   - status chip (active or archived)
   - "open the portfolio page" link
   - disclaimer line
2. **Summary KPIs:**
   - value, investment cash ("separate from your wallets"), realized, unrealized, dividends
   - one freshness bar (live / current / aging / stale / unpriced counts)
3. **Findings and risk:**
   - the findings list
   - a compact risk score card, with the factors that are missing, linking to Risk & Exit for the full detail
4. **Allocation:**
   - per-stock weights with limit markers, top 5 and largest
   - per-sector weights, with "sector not set" as its own row
   - unpriced holdings listed apart ("valued at cost")
5. **Performance:**
   - the period table, each row "available" with figures or "unavailable" with its reason
   - volatility and drawdown cards, likewise
   - the benchmark column only when EGX30 data exists, otherwise one line saying why
6. **Holdings:** the existing rows (to Stock Deep Analysis) plus sorting by value, weight or unrealized.
7. **Proposed buy:** the existing panel, unchanged.
8. **Verified news:** the existing panel.

**States:**
- loading skeleton per section
- no portfolio → existing `NoPortfolios`
- no open holdings → message
- error with retry
- a 404 for another account's portfolio id → existing "not found"
- per-metric "insufficient data"

**Layout:**
- a phone at 320–390 px shows one column with no sideways scroll; tables become stacked rows
- numbers and tickers are left-to-right inside right-to-left text

## 7. Implementation plan (each phase reviewed before the next)

| Phase | Work | Database |
|---|---|---|
| H1 | API: add `performance` (from `performanceAnalysis()`, no XP route) and a compact risk summary to `portfolioIntelligence`; shared types; API tests (values equal the existing services' values; nothing written; no interaction recorded; account isolation) | None |
| H2 | Web: header and picker, KPIs and freshness, findings and risk card, allocation, performance with unavailable states, holdings sorting; English strings | None |
| H3 | UI tests (Arabic/English render, unavailable states), browser check (both languages; 1280 / 390 / 320; picker; proposal; back/forward/reload), responsive check | None |
| H4 | Guide topic text and screenshots, roadmap row, full suite, typecheck, lint, build, strict docs check, money/XP counts compared before and after | None (read-only feature; backup still taken before any restart that loads new code, per the guardrails) |

**Dev server:** API edits happen with dev stopped between news refreshes (no edits while a refresh runs), and dev is restarted at the end.

## 8. Tests required

| Area | What's checked |
|---|---|
| API | Figures equal the portfolio page's figures and `performanceAnalysis()` exactly. Unavailable reasons pass through. Reading writes nothing to any of: investment, wallet, XP, notification, interaction tables. 404 for another account's portfolio. Archived portfolio is readable but marked. |
| Edge cases | No holdings; all unpriced; negative cash; one portfolio; sector not set |
| Shared | Any new pure helper (for example allocation grouping), with exact decimal results |
| UI | Every section in Arabic and English; unavailable texts; no Arabic left in English mode except names; right-to-left/left-to-right direction |
| Browser | Picker navigation; proposal still works; links to Stock Deep Analysis and Risk & Exit; phone widths without sideways scroll; no page errors; money/XP state unchanged |

## 9. Risks

| Risk | Mitigation |
|---|---|
| Calling a route that records interactions (XP side effect) | Use service functions only; an API test asserts `stock_interactions` and `xp_transactions` are unchanged |
| Showing a metric from too little data | Use the services' own availability rules; never compute a weaker substitute |
| Diverging from the portfolio page's numbers | Reuse the same computed figures; a test compares them |
| Response size or speed (performance needs the full price series) | It's already loaded by `loadComputed`; measure the response time in tests and the browser check |
| Duplicating Risk & Exit | Only the score summary with a link; the detail stays there |
| Manual-only prices are often stale | Freshness bar and per-holding provenance stay prominent |

## 10. Implementation record (H1–H4)

**API contract** (`GET /api/investments/portfolios/:id/intelligence`, unchanged route, read-only, records no interaction):
- H1 added two fields to `PortfolioIntelligence` (`packages/shared/src/investments/intelligence.ts`):
  - `performance`: `periods`, `benchmark`, `volatility`, `maxDrawdown`, `coverage` exactly as `performanceAnalysis()` returns them, plus `notOffered` (`NOT_OFFERED_METRICS`: Sharpe, `no_risk_free_rate`; beta, `no_benchmark_series`).
  - `risk`: `score`, `level`, `openHoldings`, `elevatedHoldings` from the same computation as `GET .../intelligence/risk` (`riskWithPerformance()` in the intelligence service runs it once for both).
- Another account's portfolio: 404. No other route changed.

**Page** (`/investments/intelligence/portfolios/:id`, `IntelligencePortfolioPage.tsx`), top to bottom:

| Section | Component | Reused from |
|---|---|---|
| Picker, figures (value, investment cash, realized, unrealized, dividends), archived badge, price-freshness strip, findings, holdings | `PortfolioPanel`, `FreshnessStrip` | Existing panel; `PRICE_FRESHNESS_LABELS` |
| Portfolio risk: score line, open/elevated holdings, factors with data, factor breakdown, link to Risk & Exit | `PortfolioRiskPanel` | `RiskScoreLine`, `RiskFactorList` (extracted from `risk.tsx`) |
| Allocation and concentration: largest, top 5, largest sector, per-stock and per-sector bars against the limits, unpriced holdings excluded and named | `PortfolioAllocationPanel` | `ConcentrationBreakdown` (extracted from `allocation.tsx`; the portfolio page uses it too) |
| Performance and historical risk: period table, EGX30 note, volatility, drawdown, coverage, metrics not calculated, market-data line | `PortfolioPerformancePanel` | `PeriodsTable`, `BenchmarkNote`, `RiskReadings` (extracted from `analysis.tsx`) |
| Proposed buy impact, verified news | `ProposalPanel`, `RelatedNewsPanel` | Unchanged |

New sections are in `apps/web/src/features/investments/portfolio-intelligence.tsx`. No figure is computed in the browser. Unavailable values show "Not available" or a dash with the reason, never 0.

**Tests:**
- API (`apps/api/test/investment-intelligence.test.ts`): 2 H1 tests (values equal `/analysis` and `/intelligence/risk`; nothing written; 404 across accounts; one-price case unavailable/insufficient).
- UI (`apps/web/test/portfolio-intelligence-ui.test.ts`): 8 tests (unavailable states, no 0%, Sharpe/beta named, available period, risk without a level, allocation and its empty state, archived/dash figures, English with no Arabic left except names).
- Responsive check: the page at 6–20 sizes in Arabic and English, no sideways scroll.

**Known limits:**
- With today's local data most performance readings are unavailable (2 recorded values, no index closes, no volume), which the page states.
- Holdings sorting from section 6 was not added.

