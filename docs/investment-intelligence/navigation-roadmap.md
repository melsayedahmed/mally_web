# Investment Intelligence: 9-page structure and roadmap

Status: structure approved 2026-11-07. Steps A and B are built. **Step C (Quant Signals & Market Scanner) is complete, with no XP:** on 2026-11-07 you decided the scanner awards no XP, so the migration in [scanner-xp-migration.md](scanner-xp-migration.md) is cancelled and was never created. **Step D (Risk & Exit Manager) is built** at `/investments/intelligence/risk`, with no migration and no XP; see [risk-exit-manager.md](risk-exit-manager.md). **Step E (Market Intelligence & News) is built** at `/investments/intelligence/news`, with no migration, no notification and no XP. **Step E.2** (same day) connected public news sources (Arab Finance Arabic and English, Al Mal, Daily News Egypt) on their own 20-minute schedule, with link checks and EGX company matching, using approved migration `0097_market_news_integrity`; see [market-news.md](market-news.md) section 7. The menu has 7 working pages; Copilot and Strategy Lab remain disabled and marked "Coming soon". Steps F–H are not started.

Date: 2026-11-07.

## 1. Navigation

The stock section already has 8 tabs. Adding 9 more there would make a row nobody can scan, so I propose this:

- The stock section keeps its single **Investment Intelligence** tab.
- Inside it, a second-level navigation lists the 9 pages, built the same way as the existing stock section tabs.
- That sub-navigation scrolls sideways on phones, and the active page is shown in the breadcrumb.

```
/investments                         (existing stock section)
└─ /investments/intelligence         Investment Intelligence
   ├─ 1  /investments/intelligence                       Command Center
   ├─ 2  /investments/intelligence/portfolios/:id        Portfolio Intelligence
   ├─ 3  /investments/intelligence/stocks/:assetId       Stock Deep Analysis
   ├─ 4  /investments/intelligence/news                  Market Intelligence & News
   ├─ 5  /investments/intelligence/risk                  Risk & Exit Manager
   ├─ 6  /investments/intelligence/scanner               Quant Signals & Market Scanner
   ├─ 7  /investments/intelligence/copilot               AI Investment Copilot
   ├─ 8  /investments/intelligence/strategy-lab          Strategy Lab & Backtesting
   └─ 9  /investments/intelligence/settings              Intelligence Settings
```

**Routes 2 and 3 need an ID.** In the sub-navigation they open the first portfolio, or the last one viewed, and the page has a picker. They live under `/intelligence/`, so they cannot clash with the existing `/investments/:id` portfolio page.

**What all 9 pages share:** the same login, Row Level Security scope, investment tables, replay calculations (`loadComputed`, `concentrationReport`, `priceAdjustment`), price provenance, notifications and XP ledger. No page gets its own data store for holdings, transactions or balances.

## 2. Status per page

**Done** means built, tested and documented. **Partial** means the content exists but not yet as its own page, or it is limited.

| # | Page | Status | What exists | What remains | Migration |
| --- | --- | --- | --- | --- | --- |
| 1 | Command Center | **Partial** | Totals, gold and silver shown separately, a card per portfolio, the disclaimer. Currently the top section of the single page | Make it its own page; link each card to page 2; add a summary row from pages 4–6 once they exist | No |
| 2 | Portfolio Intelligence | **Built (Step H, 2026-11-07/08)** | Its own route with a portfolio picker: figures and price freshness, findings, the Risk & Exit score with its factors, allocation and concentration, time-weighted performance with volatility, drawdown and coverage (each with its unavailable reason; Sharpe and beta not calculated), holdings, proposed-buy impact, verified news. One read-only API response (`/api/investments/portfolios/:id/intelligence`); records nothing, no XP. Details: `portfolio-intelligence-audit.md` section 10 | Holdings sorting (optional); EGX30 comparison appears when index closes exist | No |
| 3 | Stock Deep Analysis | **Partial** | RSI, MACD, moving averages 20 and 50, OBV, MFI, volume spike, support and resistance, evidence and limits, split restatement. Opened with `?asset=`. API route exists | Its own route; a stock picker; a link to the existing price chart. OBV and volume need a provider; MFI also needs stored high and low | No for the page. High and low columns later (plan task 2) |
| 4 | Market Intelligence & News | **Not started** | `market_news` and the existing headlines panel on the portfolio page, gated to a licensed source. Without one, nothing shows | A page for headlines about your stocks; manual disclosures you enter yourself, so it works without a feed | Additive, for manual disclosures |
| 5 | Risk & Exit Manager | **Planned** | Existing price alerts and notifications on the portfolio page. Full design in [risk-exit-plan.md](risk-exit-plan.md) | Target return, loss limit and trailing stop; a page listing every rule and its distance to firing | Yes, awaiting your approval |
| 6 | Quant Signals & Market Scanner | **Not started** | The indicator functions from page 3 | Run the indicators over your held and watched stocks only (there is no market-wide data), with sorting and filters, and a "not enough data" status per stock | No |
| 7 | AI Investment Copilot | **Not started** | `ai.service`: per-account consent, token budget, provider choice, conversations. It also has an action-execution mode | Investment context for a stock (held or not), answers that must cite evidence and state uncertainty. **Read-only:** this page will never use the action-execution mode | No. Which AI provider is your decision |
| 8 | Strategy Lab & Backtesting | **Built (Step G, 2026-11-08)** | `/investments/intelligence/strategy-lab`: CSV import of real historical prices (preview, identity by symbol/ISIN/period, sources, corrections, undo protected by experiments), strategy builder (close-price indicators), deterministic backtest engine 1.0.0 on imported prices only, saved immutable experiments with seals and re-run verification, comparison. Details: `strategy-lab.md` | Out-of-sample split; provider data once licensed | Yes: 0098_price_history, 0099_strategy_lab (local only) |
| 9 | Intelligence Settings | **Not started** | Settings already scattered elsewhere: concentration limit per portfolio, in-app financial notification preference, AI consent, market-data status | One page: first showing and linking the existing settings (no migration), then new preferences such as indicator periods or default stop percent | Additive, only for new preferences |

## 3. Roadmap

Each step is small, ends with the full test gate (typecheck, lint, full suite, strict docs check, build, browser and responsive checks), and waits for your go-ahead before the next.

| Step | Work | Pages | Needs from you |
| --- | --- | --- | --- |
| A | **Split the current page into routes 1–3**, with the sub-navigation. Pages 4–9 either join as each is built, or appear now as honest "planned" pages, depending on decision 2. A guide topic per route, and the route-test limit stays at 18 | 1, 2, 3 | Approval of this structure; decision 2 |
| B | Settings, read-only first: gather the existing settings with links | 9 | — |
| C | Risk & Exit Manager, as in `risk-exit-plan.md`: rehearsal on a throwaway database copy, then your local database with a backup | 5 | Migration approval |
| D | Scanner over held and watched stocks | 6 | — |
| E | News page and manual disclosures | 4 | Migration approval |
| F | Copilot, read-only investment context | 7 | AI provider (paid ones need approval) |
| G | Strategy Lab on stored history | 8 | Useful only after a price source exists |
| H | Provider adapter and more frequent refresh, only after the Borsa test and licence checks | 3, 4, 6, 8 | Borsa keys; licence; any cost |

**Placeholders and the guide:** pages shown as "planned" are real routes, so the guide check requires a topic for each, or an entry in its excluded list. I propose a short topic per planned page that says plainly what is not built yet. The alternative is to not add routes 4–9 until each is built, which keeps the navigation smaller but hides the roadmap from users. Your call (section 4).

## 4. Decisions for you

1. **Navigation:** one Intelligence tab with a 9-entry sub-navigation (my recommendation), or 9 entries directly in the stock section's tabs?
2. **Routes for unbuilt pages:** show pages 4–9 now as "planned" pages, or add each route only when it is built? I recommend adding each when built, so no user meets an unfinished page. The sub-navigation then grows step by step.
3. **Order:** A, B, C, D, E, F, G, H as above, or a different priority?
