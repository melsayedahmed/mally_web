# Risk & Exit Manager: proposed migration and plan

Status: **superseded on 2026-11-07.** Step D was built without a migration, as described in [risk-exit-manager.md](risk-exit-manager.md). Saved stop-loss and target levels are the existing price alerts, read as they are. The percentage-of-cost and trailing-stop rules proposed below were **not built**, and the migration was **never created**. The proposal stays here as a record, and needs fresh approval before any of it is used.

Original status: for review. Nothing here has been run. The SQL below is only in this document. It must not go into `apps/api/src/db/migrations/` until you approve it, because the dev server applies any file there as soon as it appears.

Date: 2026-11-07.

## 1. What it does

For each stock, you can set three alert-only rules:

| Rule | Fires when | Example |
| --- | --- | --- |
| Target return | Price ≥ average cost × (1 + X%) | Tell me at +20% |
| Loss limit | Price ≤ average cost × (1 − X%) | Tell me at −10% |
| Trailing stop | Price ≤ highest price since the rule was set × (1 − X%) | Tell me if it falls 8% from its high |

The alert is a notification. The app never sells, places an order, or changes a holding, a balance or a wallet.

## 2. Main design decision: extend the existing alerts

These become three new conditions on `investment_alerts`, not a new table. That reuses what already works and is tested: Row Level Security, the limit per stock, one-shot firing, re-arming, `notify_investment_alert()` with its dedupe key and notification preferences, and the daily job.

| Alternative | Why not |
| --- | --- |
| A new `investment_exit_rules` table | Strictly additive, but it creates a second alert lifecycle and a second notification function, which the brief asks to avoid |
| A stored high-water-mark column | Cannot be corrected: a mistyped price of 1000 instead of 100 would stay as the high and trigger a false stop. See below |

**The trailing high is calculated, not stored,** which matches your freshness decision. It is the highest of the rule's starting price and the prices recorded since it was armed, restated for splits and bonus shares. Correcting or deleting a wrong price therefore corrects the high.

The trade-off: there is one stored quote per stock per day, so a high between refreshes is not seen. This does not matter with manual or daily prices. It needs revisiting only if an intraday feed is ever approved.

## 3. Proposed migration

`0097_risk_exit_rules` (next free number; re-check before creating).

```sql
-- Three more alert conditions. Existing rows and their meaning do not change.
ALTER TABLE investment_alerts DROP CONSTRAINT investment_alerts_condition_check;
ALTER TABLE investment_alerts ADD CONSTRAINT investment_alerts_condition_check
  CHECK (condition IN ('price_above', 'price_below', 'change_up', 'change_down',
                       'return_target', 'loss_limit', 'trailing_stop'));

ALTER TABLE investment_alerts DROP CONSTRAINT ck_investment_alerts_rule;
ALTER TABLE investment_alerts ADD CONSTRAINT ck_investment_alerts_rule CHECK (
  (condition IN ('price_above', 'price_below')
     AND target_price IS NOT NULL AND reference_price IS NULL AND change_percent IS NULL)
  OR (condition IN ('change_up', 'change_down')
     AND target_price IS NULL AND reference_price IS NOT NULL AND change_percent IS NOT NULL
     AND (condition = 'change_up' OR change_percent < 100))
  OR (condition = 'return_target'
     AND target_price IS NULL AND reference_price IS NULL AND change_percent IS NOT NULL)
  OR (condition = 'loss_limit'
     AND target_price IS NULL AND reference_price IS NULL AND change_percent IS NOT NULL AND change_percent < 100)
  OR (condition = 'trailing_stop'
     AND target_price IS NULL AND reference_price IS NOT NULL AND change_percent IS NOT NULL AND change_percent < 100)
);

-- What the rule was measured against when it fired (average cost or trailing high), kept for the record.
ALTER TABLE investment_alerts ADD COLUMN basis_price NUMERIC(18,4) CHECK (basis_price > 0);
```

**This is not purely additive, and you should know exactly how.** Widening a `CHECK` requires dropping and re-adding it.

- **Data:** no row is inserted, updated or deleted, and no ID changes. Every existing rule stays valid, and the old conditions keep their exact rules.
- **Locks:** Postgres briefly locks `investment_alerts` and scans it to validate. The table is small, and the runner applies each migration in one transaction, so a failure leaves everything as it was.
- **Not touched:** `notify_investment_alert()`, `market_quotes`, `investment_transactions`, wallets, XP.
- **Assumption to verify:** the name `investment_alerts_condition_check` is Postgres's automatic name. The rehearsal in section 6 proves it locally. Production comes from the same migration files, but I have no access to confirm it there.

**Undoing it:** migrations are forward-only, and the runner checks the checksum of applied ones, so an applied file is never edited. Before any new rule exists, a follow-up migration can restore the old constraints and drop the column. After new rules exist, those rows would have to be removed first, which would need your explicit approval. Restoring a backup is the last resort.

### Deliberately left out

| Item | Why |
| --- | --- |
| Quote high, low and volume columns | Nothing would fill them until a source is approved, and Risk & Exit does not need them. Add them as a separate migration once the Borsa test shows a source supplies them. Volume keeps being read from `metadata` until then |
| A stored price quality or freshness status | Your decision: calculated on read |
| New XP tables or rules | See section 5 |

## 4. Behaviour rules

Existing rules that carry over: a stale price never fires an alert, only a price recorded after arming can fire it, and it fires once until re-armed.

New rules, each with a test:

1. **Average cost comes from the replay engine,** never stored in the rule. A later buy or sale moves the target, because the real average cost moved.
2. **Target return and loss limit need an open holding.** With no shares, the rule waits and says so, and it does not fire. Trailing stops also work on watched stocks, using the starting price.
3. **Trades do not fire rules.** A buy can move the target past the last price; the rule then fires on the next price recorded, so only a new price ever fires a rule.
4. **Splits and bonus shares must not cause false stops.** A 2-for-1 split halves the price, so the high is restated with the existing `priceAdjustment` before comparing.
5. **Backdated prices cannot affect the rule.** A price dated before arming is ignored, even if entered later.
6. **Re-arming a trailing stop restarts it from the current price,** or the old high could fire it at once. If there is no usable current price, re-arming is refused with a clear message.
7. **The notification states the facts:** price, date, source, the basis used, and that it is an alert and not an order. Delayed, closing and manual prices are labelled as such, never as live.
8. **A price gap reports the actual price,** not the stop level, since nothing was executed at the stop.

**Known limit in the existing alerts:** the older `price_below` and `change_down` rules are not adjusted for splits, so they can fire falsely after one. I would not change existing behaviour here without your approval.

**When rules are checked:** as today, when a price is entered and in the daily job after a provider refresh. With manual prices, a stop can only fire when you record a price, and the page must say this. No new worker or scheduler is needed.

## 5. XP

Your rule: no XP for opening pages, viewing stocks, refreshing prices or background analysis; only deliberate actions, with idempotency and daily limits.

- Rule checks and firing award nothing.
- The Risk & Exit pages do not call `recordInteraction`.
- Creating a rule counts through the existing `alert` activity evidence in `stock-rewards.service.ts`, with its existing limits. No new reward is added, and tests will confirm that editing, re-arming or firing cannot earn it again.

**Conflict with your rule in existing code.** Existing read routes already call `recordInteraction` when opened, including `performance_review`, `risk_review`, `news_review`, `rebalance_review`, `allocation_review`, `pl_review`, `dividend_history` and `offering_review`. I have not checked how much XP each one leads to, and I have not changed them, because that changes existing rewards. See question 2 in section 8.

## 6. Tasks, in order

No task starts until you approve this plan. Tasks 1 and 3 are the only ones that touch a database.

| # | Task | Tests |
| --- | --- | --- |
| 1 | **Rehearsal, with your approval:** write the migration, then apply it to a throwaway copy of the local database, with no server running against it. Compare table counts and existing alert rows before and after | Migration test: old rules unchanged, invalid new rules refused |
| 2 | Shared: new conditions, labels in both languages, pure functions for target, stop price and trailing high | Exact decimal boundaries; high only rises; split restatement; backdated prices ignored |
| 3 | **Local database, with your approval:** stop dev, confirm the ports are free, back up `pfm`, apply, and restart | Health check; row counts match the backup |
| 4 | API: create, update and re-arm through the existing alert routes; `evaluateAlerts` loads replay figures only when a new rule is pending; record `basis_price` | Fires once under repeated evaluation; duplicate notification blocked; stale price never fires; no open holding waits; re-arm restarts |
| 5 | Financial integrity and isolation | Table fingerprint shows only alerts and notifications change; another user's rule returns 404, under RLS; no XP on check or firing |
| 6 | UI: risk panel on the stock view (stop price, distance, basis, waiting state) and rule form, in Arabic and English, RTL and LTR | UI tests; browser and responsive checks |
| 7 | Guide topic, screenshots, `docs:check`, full suite | Full gate |

**Before any production release:** a push to `main` auto-deploys and auto-migrates, so it needs your explicit approval and a verified production backup first. Old code keeps working with the new schema, so deploying the migration together with the code carries no ordering problem.

## 7. Borsa test (your decision 1): not started

It needs free Alpha Vantage or Finnhub keys, which only you can create.

- **Isolation:** a folder outside this repository, on its own port. No code from it enters the app, no adapter is written, and nothing reaches other users. Keys go in that folder's environment only, and are never logged.
- **To measure:** whether EGX symbols are covered on free tiers at all, how fresh the data is, whether it gives a timestamp, high, low and volume, the actual rate limits, and reliability over several days.
- **To read:** each upstream provider's terms for redistribution and use in a multi-user product. Borsa's own README says it is "software, not a market-data license". Yahoo stays off, because it is unofficial.
- **Outcome:** a written result for you. Public use stays blocked until licensing, terms, reliability and rate limits are all verified. Manual entry remains the fallback.

## 8. Questions for you

1. **Approve the migration approach,** including dropping and re-adding the two `CHECK` constraints? The strictly additive option is a separate table, which brings the duplicate alert lifecycle from section 2. I recommend the constraint change.
2. **What should happen to the existing XP on read routes?** I recommend leaving them for now and listing what each one awards, so you can decide with the numbers. Removing them changes existing rewards and mission progress for current users.
3. **Should the older price-drop alerts get the split fix too?** I recommend a separate small change, after this.
4. **Can you provide free Alpha Vantage or Finnhub keys** for the Borsa test? Task order above does not depend on it.
