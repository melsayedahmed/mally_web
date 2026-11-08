# Risk & Exit Manager: formulas, data and limits

Status: **built 2026-11-07 (Step D), with no migration and no XP.** Route: `/investments/intelligence/risk` (optional `?portfolio=<id>`; without it, the first active investment portfolio).

Code: [risk.ts](../../packages/shared/src/investments/risk.ts) (pure calculations), `riskReport()` in [investment-intelligence.service.ts](../../apps/api/src/services/investment-intelligence.service.ts), [risk.tsx](../../apps/web/src/features/investments/risk.tsx) (page).

## 1. What is actual and what is hypothetical

| Part | Kind | Source |
|---|---|---|
| Overview, score, risk per stock, drawdown | **Actual** | Your records, read on request |
| Risk/reward from your alerts | **Actual levels, calculated ratio** | Your existing price alerts |
| Exit planning (stop-loss, take-profit 1–3, risk/reward) | **Hypothetical** | Values you type; calculated in the page, saved nowhere |
| Position sizing | **Hypothetical** | Values you type, including the capital |
| Market stress scenarios | **Hypothetical** | Current holdings × a percent you choose |

The page records nothing. It never creates a trade, sell order, price, alert, notification, journal entry or XP, and it doesn't call the read routes that record stock interactions.

## 2. Data reused, not recalculated

| Figure | Comes from |
|---|---|
| Value, cash, cost, unrealized gain or loss, average cost, quantity | The replay engine, through `loadComputed` |
| Weights, largest position, top 5, sectors, your limits, share without a reliable price | The existing concentration report |
| Price, source, freshness | `priceProvenance`, the same as the other Intelligence pages |
| Portfolio volatility and maximum drawdown | `performanceAnalysis`, on the time-weighted return index over 1 year (called as a service, so no interaction is recorded) |
| Each stock's volatility and maximum drawdown | The same analysis, on prices restated for splits and bonus shares |
| Bearish signals, support | The Step C scanner and Stock Deep Analysis indicators |
| Liquidity | The scanner's average daily traded value (provider volume only) |
| Saved stop-loss and target levels | Existing price alerts: "price below" and "drop by %" count as stop-losses; "price above" and "rise by %" count as targets (`alertTargetPrice`) |

## 3. The portfolio risk score (0–100)

**Formula:** score = Σ (weight × factor score) ÷ Σ weights of the factors with data, rounded to a whole number.

**Contributions** are shown as weight × factor score ÷ 100.

| Factor | Weight | Factor score (0–100) | Needs |
|---|---:|---|---|
| Single-stock concentration | 25 | Largest weight *w* against your limits *W* (warning) and *H* (high): 40·w/W up to *W*; 40 + 30·(w−W)/(H−W) up to *H*; 70 + 30·(w−H)/(100−H) above | At least one priced stock |
| Sector concentration | 10 | Largest sector *s* against your sector limit *S*: 50·s/S up to *S*; 50 + 50·(s−S)/(100−S) above | Every stock has a sector |
| Volatility | 20 | Annualized volatility ÷ 60% × 100 | 20 or more daily return steps |
| Drawdown | 15 | Maximum drawdown ÷ 40% × 100 | 5 or more recorded value steps |
| Price freshness | 15 | Share without a reliable current price × 2 | A concentration base |
| Technical condition | 10 | Share of checked value with a bearish signal today | Checked stocks (15 or more prices) worth at least 50% of the stocks' value |
| Liquidity | 5 | Days to sell the largest position at 10% of its average daily traded value ÷ 20 × 100 | Volume for every priced stock |

**Levels:** below 25 is low, below 50 moderate, below 75 high, and 75 or more critical.

**Insufficient data:** when the factors with data make up less than 60% of the weight, no score or level is given. Missing data is never counted as zero risk. The page shows the partial score from the available factors, labelled as not a classification, and states what each missing factor needs.

**Reproducible:** the same records give the same score. The API tests check this, including under parallel requests.

**Scale references:** 60% volatility, 40% drawdown, 20 days and the ×2 freshness multiplier are reference points chosen to make the scale readable. They are not calibrated against outcomes. The score is a transparent estimate of exposure, not a validated prediction.

## 4. Risk per stock

Each finding adds points:

| Finding | Points |
|---|---:|
| Weight above your high limit | 2 |
| Weight above your warning limit | 1 |
| Unrealized loss of 20% or more | 2 |
| Unrealized loss of 10% or more | 1 |
| A bearish scanner signal today | 1 |
| Large moves: annualized volatility of 50% or more, or a maximum drawdown of −30% or worse | 1 |
| Stale price | 1 |

**Level:** 0 points is low, 1 moderate, 2–3 high, and 4 or more critical. A stock with no price is "insufficient data", never "low".

**Elevated** means high or critical.

## 5. Planning formulas

All prices use 4 decimals and amounts 2, with exact decimal arithmetic. Fees are excluded.

### Stop-loss

The stop price is either entered directly, or calculated as price × (1 − p%).

| Output | Formula |
|---|---|
| Loss per share | price − stop |
| Position loss | quantity × (price − stop) |
| Result against your cost | quantity × (stop − average cost) |
| Portfolio impact | −position loss ÷ portfolio value |

**Refused:** a stop at or above the price, a zero or negative value, and a percent of 100 or more.

**Suggested levels:**
- **Saved:** your saved alerts.
- **Calculated:** the nearest support, and 1, 2 and 3 × the daily close-to-close standard deviation.

**ATR is not available,** because it needs each day's high and low, and the app stores one close per day.

### Take-profit (targets 1–3)

The target is either entered directly, or calculated as price × (1 + p%).

| Output | Formula |
|---|---|
| Profit per share | target − price |
| Position gain | quantity × (target − price) |
| Return on cost | (target − average cost) ÷ average cost |
| Portfolio impact | position gain ÷ portfolio value |

### Risk/reward

**Ratio:** (target − price) ÷ (price − stop).

It isn't calculated when a level is missing, the stop isn't below the price, or the target isn't above it. The reason is shown instead.

For your saved alerts, the page uses the nearest enabled, untriggered alert below the price as the stop and the nearest above it as the target.

### Position sizing

| Output | Formula |
|---|---|
| Maximum risk | capital × risk% |
| Risk per share | entry − stop |
| Quantity | ⌊maximum risk ÷ risk per share⌋, and no more than ⌊capital ÷ entry⌋ (flagged when capped) |

**Capital is typed in.** Cash wallet balances are never assumed to be available.

**Refused:**
- the entry at or below the stop (long positions only)
- a zero or negative value
- a risk percent outside 0.01–100%
- a case where not even one share fits within the maximum risk

### Stress scenarios

Every priced stock falls by *p*% (presets of 5, 10, 15 and 20%, or a custom value up to 100%). Cash doesn't change, and unpriced stocks are left out and counted.

| Output | Formula |
|---|---|
| Loss | Σ value × p |
| Loss percent | loss ÷ (priced value + cash) |
| Contributors | Ranked by their share of the loss |

This is a proportional model, not a forecast.

### Drawdown

The portfolio's drawdown uses the time-weighted index, so deposits and withdrawals don't count as gains or losses. Its peak is an index value, not an amount.

| Output | Formula |
|---|---|
| Recovery needed | 1 ÷ (1 + drawdown) − 1 |
| A stock's current drawdown | Last restated close ÷ highest restated close − 1 |

No value is filled in between recorded dates.

## 6. Alerts and monitoring

| Alert | Status |
|---|---|
| Price near or at a stop-loss, or at a target | **Existing price alerts.** Checked when a price is recorded and in the daily job, with one notification per firing (dedupe key) that follows your notification preferences. With manual prices, an alert is only checked when you record a price. |
| Concentration over a limit | **Existing.** Concentration alerts, checked in the daily job. |
| Large loss, stale price data, drawdown over a limit | **Not built.** Each needs a new notification kind and a change to the daily job, so it is beyond the no-migration scope. It can be proposed separately. |

The page itself sends no notification and runs no background job.

## 7. Known limitations

- **Manual prices:** with one manual price per stock, volatility, drawdown, technical and liquidity data are missing, so most portfolios show "Insufficient data" until daily prices exist. This is the honest result.
- **Volume:** liquidity needs volume from an approved provider, and none is active.
- **No ATR,** as above.
- **Sector concentration** counts only when every stock has a sector.
- **Saving a planned level** is done on the investment portfolio's Alerts tab (existing feature), not on this page.
- **Saved levels in percent:** a "drop by %" or "rise by %" alert is read at its target price, measured from its reference price, not from your average cost.
- **Drawdown chart label:** in the reused drawdown chart (also on the Performance tab), the leftmost date label on a short series is anchored past the chart's edge. This is pre-existing and not changed.
