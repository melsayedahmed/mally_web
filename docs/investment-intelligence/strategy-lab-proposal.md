# Strategy Lab: CSV price import and migration proposals (for approval)

**Status:** revision 3, 2026-11-07. **Implemented 2026-11-08 (Step G):** migrations 0098 and 0099 applied to the local database only, SQL unchanged; what was built and the engine decisions (part C) are in `strategy-lab.md`.
- Revision 3 adds your two conditions: one price basis per series and per experiment (A9, B2 `price_basis`), and identity checked by symbol, ISIN and period, with ambiguous cases shown for you to resolve (A4, B1 `identity_evidence`).
- Nothing here is built, and no migration file exists or has been applied.
- Approving this design isn't approval to create or apply a migration. Each migration needs its own explicit approval.

**Approved so far:**
- Decision 1: real historical prices come from a CSV import (option C). No paid provider.
- Decision 2: preparing a schema design (this document).

**Changes in revision 2:**
1. Historical and delisted stocks are supported, with their own identity and listing period (A4).
2. Prices for the same stock and day from different sources are kept side by side; a backtest uses exactly one source (A6, B1).
3. Re-imports, other sources, corrected files and price differences each have a defined behaviour. The preview shows the differences, and nothing is overwritten automatically (A7).
4. Reproducibility covers the exact data versions, strategy, engine, calendar, adjustments and data-handling rules, not just a fingerprint (B3).
5. **Migration order is reversed:** `0098_price_history` creates the price tables first, then `0099_strategy_lab` creates strategies and experiments, which refer to them.

**Data available today** (Phase 0 audit, local database):
- 0 provider prices and 0 index closes
- 5 manual prices across 4 stocks
- no volume, high or low anywhere

---

## A. CSV import specification

### A1. File

- **Format:** CSV only (`.csv`), UTF-8 with or without a byte-order mark.
- **Separator:** comma, semicolon or tab, detected from the header row.
- **Quoting:** fields may be in double quotes. A quote inside a quoted field is doubled (`""`).
- **Limits:**
  - at most 5 MB per file
  - at most 50,000 data rows
  - at most 50 instruments per file
  - at most 300,000 stored bars per account
  - a file over any limit is refused before anything is read further
- **Header:** the first non-empty row. Names are matched case-insensitively after trimming, in English or Arabic:

| Column | Accepted header names | Required |
|---|---|---|
| `symbol` | symbol, ticker, code, الرمز | Required, unless one instrument is chosen for the whole file in the form |
| `date` | date, trade date, التاريخ | **Required** |
| `close` | close, closing price, last, الإغلاق, سعر الإغلاق | **Required** |
| `open` | open, opening price, الافتتاح | Optional |
| `high` | high, الأعلى | Optional |
| `low` | low, الأدنى | Optional |
| `volume` | volume, shares traded, الكمية, حجم التداول | Optional |
| `isin` | isin | Optional; helps tell apart two companies that used the same ticker at different times |
| `name` | name, company, الشركة | Optional; required for an instrument not on the current list (A4) |

- **Refused columns:**
  - "Adj Close" (and "adjusted close" / "الإغلاق المعدل") is never read as `close`. Adjustment is declared per import (A9).
  - A column named only "price" is used as `close` only after you confirm that mapping in the preview.
- **Other columns** are listed as ignored, and nothing is read from them.

### A2. Dates and time zone

- **A row is one EGX trading day.** The date is the Cairo calendar date of that session.
- **Times are refused:** a value with a time or zone is rejected, never converted, because converting could move a close to another day.
- **Accepted formats:** `YYYY-MM-DD` (preferred), `YYYY/MM/DD`, `DD/MM/YYYY`, `DD-MM-YYYY`, `DD.MM.YYYY`.
- **Month-first dates (`MM/DD/YYYY`):** only when you choose that format.
  - With "automatic", a file whose day/month order can't be decided is refused.
  - A file that mixes formats is refused.
- **Valid range:** 1 Jan 1997 to today (Cairo). A future date is rejected.
- **Listing period:** a date before an instrument's declared listing date or after its delisting date is rejected (A4).
- **Trading days:** a date on a day the trading calendar marks as non-trading is rejected with that reason. Today that means weekdays the market settings don't list (by default Friday and Saturday). Public holidays aren't known to the app, so a row dated on one is accepted as given. The calendar used is recorded with every import and every experiment (B3).

### A3. Numbers and price fields

- **Number format:** decimal point only. Thousands separators are accepted only as `1,234,567.89`.
- **Ambiguous numbers are rejected:** a value like `12,5` is rejected, never guessed.
- **Digits:** Arabic-Indic digits are read as digits. A currency sign or `%` makes a value invalid.
- **Price limits:** each price must be above 0 and at most 1,000,000, with at most 4 decimals.
- **Volume:** a whole number of shares from 0 to 10^15. A value of 0 is kept: 0 means no trade.
- **Row consistency** (whenever the values are present): `low ≤ open ≤ high`, `low ≤ close ≤ high`, `low ≤ high`.
  - A row that breaks these is **rejected whole**, never partly kept.
- **Coverage is reported per field and per instrument**, for example "high/low on 0 of 812 days". A field that's absent is stored empty, never derived.
- **Large moves:** a close more than 30% away from the previous close of the same instrument and source is accepted but **flagged** as a possible unrecorded split or bonus issue (A9).

### A4. Instruments, including delisted ones

- **Identified by an instrument record, not by its ticker alone.** A ticker can be reused by another company after a delisting, so every imported price belongs to an *instrument* in your account. The instrument holds:

| Field | Meaning |
|---|---|
| `symbol` | The ticker as traded in that period (capitals) |
| `name` | Company name as listed |
| `isin` | Optional, but the strongest identity when present |
| `listed_on` / `delisted_on` | Listing period. Either may be unknown (empty); `delisted_on` is empty while it's still listed. |
| `status` | `listed`, `delisted` or `unknown` |
| `identity_basis` | `reference_list` (matched to the app's current EGX list) or `user_declared` (you entered it) |

- **Identity is checked with symbol, ISIN and period together. Nothing is created without confirmation.** For each symbol in a file, the preview finds the candidate instruments: your existing instruments with that symbol, plus the current reference list. It then classifies the file's rows:

| Case | Evidence | Outcome |
|---|---|---|
| **ISIN match** | The file's ISIN equals an existing instrument's ISIN, and every row date is inside its listing period (or the period is unknown) | Rows assigned to it. `identity_evidence = isin`. |
| **ISIN conflict** | The file's ISIN differs from the ISIN of the only candidate for that symbol and period, or the same ISIN appears under two symbols | **Shown as a conflict; rows not imported** until you correct the file or declare a separate instrument |
| **Symbol + period, one candidate** | No ISIN in the file; exactly one candidate's listing period covers every row date | Shown for **confirmation** ("these rows are <name>, listed <from>–<to>") with the evidence `symbol_and_period`. Nothing is assigned until you confirm. |
| **Current list only** | No ISIN; the symbol is on the current list; no existing instrument; the list gives no listing date | Shown for confirmation as `symbol_only_confirmed`. The preview warns that a ticker may have belonged to another company before, and that rows earlier than you can vouch for should be removed. |
| **Several candidates / period overlap** | Two or more candidates cover some row dates, or the rows straddle a known delisting and relisting | **Ambiguous:** listed with the candidates and the dates in question. You assign each date range to one instrument, or the rows aren't imported. Never guessed. |
| **No candidate** | Symbol not on the list and not among your instruments | You may **declare** a historical instrument: name required; ISIN, listing and delisting dates optional. `identity_basis = user_declared`, evidence `isin` if given, else `symbol_only_confirmed`. It's created only on confirm, and labelled "declared by you" everywhere. |

  - Two instruments may share a symbol only with non-overlapping listing periods or different ISINs. The database blocks a duplicate ISIN or the same symbol with the same listing start; the API refuses overlapping periods.
  - The evidence and the confirmation time are stored on the instrument (`identity_evidence`, `identity_confirmed_at`) and copied into every experiment's instrument snapshot (B3).
- **Survivorship bias:**
  - A backtest universe can include delisted instruments for the dates they traded.
  - A position still open at a delisting date is closed at the last imported close on or before that date, and marked "delisted".
  - If no delisting date is known, the data simply ends. The result says "data ends (reason unknown)" and never invents a delisting price.
  - The results show how many instruments in the universe were delisted, and when.
- **Not held is fine:** an instrument doesn't need to be held in any portfolio.

### A5. Sources and attribution

- **Sources are kept per account,** each named once:

| Field | Stored |
|---|---|
| Name | **Required**, 1–120 characters, unique in your account, e.g. "EGX daily bulletin", "Broker X export" |
| Kind | `exchange`, `broker`, `data_vendor`, `publication` or `other` |
| Link | Optional, `https://` only |
| Notes | Optional |

- **Each import records:**
  - its source
  - file name, size and SHA-256 hash
  - the adjustment declaration (A9)
  - the import mode (A7)
  - the date format used
  - the validation-rules version
  - the first and last date, row counts, and the reason for every rejected row
  - the confirmation time
- **Labels everywhere:**
  - "Imported: <source>, <import date>"
  - "Manual" (your typed prices)
  - "Provider: <name>"
  - "Declared instrument" when the identity is `user_declared`

### A6. Several sources for the same instrument and day

- **Every import's bars are stored as given and never replaced.** The same instrument and day can therefore have one bar per source, and also one per import of the same source (corrections, A7).
- **Unique keys** (B1):
  - one bar per import, instrument and day: `UNIQUE (import_batch_id, instrument_id, bar_date)`
  - nothing is unique across imports or across sources, by design
- **The series of a source:** for one instrument and one source, the price series is resolved by a fixed, versioned rule (`resolution_rule_version = 1`):
  1. Take that source's imports that aren't undone, oldest first.
  2. An import in `add_missing` mode contributes only dates not yet in the series.
  3. An import in `correction` mode replaces the series' values on the dates it contains. The earlier bars stay stored and visible as superseded.
  4. Nothing is filled in between dates.
- **A backtest picks exactly one source:** the run configuration names one source for the whole run.
  - Instruments with no bars from that source in the period are excluded and listed with the reason.
  - Sources are never mixed in one run, and never merged into one series.
  - When a provider is active some day, it counts as one more source to choose from, not a fallback.
- **Comparing sources:**
  - For an instrument with bars from two sources, the import preview and the source panel show how many days differ by more than 0.5% on the close.
  - They also show the largest difference, with dates.
  - This is information only: nothing is chosen or merged automatically.

### A7. Re-imports, other sources, corrected files and differences

| Situation | How it's detected | Preview shows | What happens on confirm |
|---|---|---|---|
| **The same file again** (same SHA-256, same source) | File hash against your earlier imports from that source that aren't undone | "This file was imported on <date>"; every row "already present" | Confirm is disabled: nothing would be added. Undo the earlier import first if you really want to load it again. |
| **Same period, another source** | Different source | That source's coverage, plus the cross-source differences (A6) as information | Stored as that source's bars. The other source's bars are untouched. |
| **Corrected file from the same source** | Same source, different hash, overlapping dates | A **difference table** per instrument: dates added, dates changed (old → new for every field), and dates present before but missing from the new file | You must choose a mode. **Default: add missing dates only** (changed dates are kept as they were and listed as skipped). **Correction:** the new values take effect from this import for the dates it contains; the old bars stay stored as superseded. Dates missing from the new file are never deleted. |
| **Different prices between imports** | Any changed field on the same instrument, source and date | In the difference table; changes over 0.5% highlighted | Only the mode you chose applies. No automatic overwrite, ever. |
| **Within one file** | The same instrument and date twice | Identical rows count once; differing rows are rejected as a conflict | Rejected rows aren't stored. |

**Repeated confirmations:** a request id makes a double-click or network retry of "Confirm import" create one import, not two.

### A8. Missing data and suspensions

- **Gaps stay gaps:** missing days are never filled, interpolated or copied forward.
- **The preview reports per instrument:**
  - first and last date, and the number of days
  - trading days without a bar (by the calendar in force)
  - the longest gap
- **A gap of more than 5 trading days** is labelled a *possible suspension or missing data*.
- **Backtests treat gaps conservatively:**
  - No signal is read across a gap that breaks an indicator's look-back window.
  - No order fills on a day without a bar.
  - A position held through a gap is valued at its last known close, and the gap is shown on the equity curve.
  - The exact rules are part of the data-handling rules version (B3), and come with the engine design.

### A9. Corporate actions (splits, bonus shares) and the price basis

- **Each import declares** "as traded (not adjusted)" or "adjusted by the source for splits/bonus". There is no "don't know".
- **Price-basis policy (never mixed):**
  1. **One basis per series.** All imports of one instrument from one source must share one declaration. An import whose declaration differs from that source's earlier imports for the same instrument is **refused in the preview**, with the reason. If a provider really publishes both kinds, record them as two sources (for example "X, as traded" and "X, adjusted").
  2. **One basis per experiment.** A backtest runs on exactly one price basis for all its instruments:
     - **`as_traded_app_adjusted`:** as-traded series, restated by the app with your recorded corporate actions (rule version recorded).
     - **`source_adjusted`:** source-adjusted series, used as given.
     
     Instruments whose series has the other basis are excluded and listed with the reason.
  3. **Recorded with every experiment:**
     - the basis (`price_basis` in B2)
     - the adjustment rule version
     - the exact factors applied (`adjustments`)
     
     A re-run with a different basis isn't a reproduction.
  4. **A source-adjusted series is never adjusted again** by the app, and an as-traded series is never used unadjusted in a backtest.
- **"As traded":** prices before each split or bonus issue are restated using the corporate actions you recorded for the same instrument (the app's existing rule, `priceAdjustment`). Volume is restated the other way.
  - A flagged jump (A3) with no recorded action produces a warning on that instrument in the backtest. That instrument can be excluded, or the backtest refused for it.
- **"Adjusted by the source":** used as given, never adjusted twice.
- **Snapshot:** the adjustment factors actually applied are stored with each experiment (B3), so a later change to your corporate actions can't change a saved experiment.
- **Dividends:** price files carry none, so backtests measure **price return only** and say so.

### A10. Indicators by available fields (marked explicitly)

| Needs | Indicators and rules | Close-only data |
|---|---|---|
| Close | RSI, MACD, simple/exponential moving averages, price crossing an average, N-day closing high/low breakout (support/resistance from closes), returns, volatility, drawdown | Available |
| Close + high + low | ATR, high/low support/resistance, stochastic | **Unavailable**, "needs high/low"; option disabled |
| Close + volume | OBV, volume spike, liquidity filter | **Unavailable**, "needs volume" |
| Close + high + low + volume | MFI | **Unavailable**, "needs high, low and volume" |
| Open | Next-day **open** execution | Without an open, orders fill at the next day's close, and the run says so |

- **Per-instrument availability:** an indicator is available for an instrument in a run only if every bar in its look-back window, from the chosen source, has the needed fields. Otherwise it's unavailable for that instrument, with the reason in the results.

### A11. Preview, confirmation and undo

1. **Upload and preview (writes nothing):** returns
   - detected columns, format and calendar
   - instrument matches and declarations needed
   - per-instrument coverage and field coverage
   - accepted and rejected rows with reasons (the first 500 shown, all counted)
   - "already present" rows
   - the difference table against the same source (A7) and the cross-source summary (A6)
   - warnings: large moves, gaps, unrecorded splits, dates outside a listing period
2. **Confirm:**
   - Requires the source, the adjustment declaration, any instrument declarations, and the mode when a difference exists.
   - The import runs in **one database transaction**: every accepted row is stored, or none is.
   - It's recorded in the existing import history (`import_batches`, dataset `price_history`) plus its price-specific details (`price_imports`, B1).
3. **Undo:**
   - From the import history, undo deletes exactly that import's bars and marks the batch `undone`. The history entry stays.
   - Undo is **refused** while any saved experiment used that import (B2 `strategy_experiment_sources`). The refusal names the experiments; you can delete them first.
   - Undoing a correction makes the series fall back to the earlier bars, which were never removed.
4. **Nothing else is touched:**
   - An import or undo never writes manual prices (`investment_prices`), provider prices (`market_quotes`), transactions, valuations, XP or notifications.
   - Imported bars don't feed portfolio valuation, profit/loss, the price chart, Stock Deep Analysis, the scanner or Risk & Exit, so existing calculations don't change. Using them there would be a separate proposal.

### A12. Account isolation

- **Everything here belongs to one account:** sources, instruments, imports, bars, strategies and experiments.
- **Same isolation as every user table:**
  - Row Level Security with the `tenant_isolation` policy
  - `user_id` defaulting to the signed-in account
  - composite foreign keys, so a row can only point at the same account's rows
- **Not shared,** because one person's unverified file would otherwise change another person's results.
- **Account deletion** removes all of it.

---

## B. Migrations (proposal: not created, not applied)

**Order and dependencies:**

```
import_batches (exists, 0017) ─┐
users (exists) ────────────────┼─> 0098_price_history:  price_sources, price_instruments, price_imports, imported_price_bars
                               └─> 0099_strategy_lab:   strategies, strategy_experiments, strategy_experiment_sources
                                                        (strategy_experiments -> price_sources; strategy_experiment_sources -> price_imports)
```

- **0098** depends only on existing tables. **0099** depends on 0098.
- **Both are additive:** new tables only; no existing table, column, row, trigger or grant changes.
- **Each migration needs its own approval.** 0099 can't be applied without 0098, but 0098 can be applied alone.

### B1. `0098_price_history`

```sql
-- Where imported prices come from (per account).
CREATE TABLE price_sources (
  id          INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind        TEXT        NOT NULL CHECK (kind IN ('exchange', 'broker', 'data_vendor', 'publication', 'other')),
  url         TEXT        CHECK (url ~ '^https://' AND length(url) <= 500),
  notes       TEXT        CHECK (length(notes) <= 500),
  archived_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_price_sources_user_id UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX uq_price_sources_name ON price_sources (user_id, lower(btrim(name)));

-- A traded security over its listing period, including delisted ones (per account).
CREATE TABLE price_instruments (
  id             INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  exchange       TEXT        NOT NULL DEFAULT 'EGX' CHECK (exchange = 'EGX'),
  symbol         TEXT        NOT NULL CHECK (symbol ~ '^[A-Z0-9.]{1,20}$'),
  name           TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  isin           TEXT        CHECK (isin ~ '^[A-Z]{2}[A-Z0-9]{9}[0-9]$'),
  listed_on      DATE,
  delisted_on    DATE,
  status         TEXT        NOT NULL CHECK (status IN ('listed', 'delisted', 'unknown')),
  identity_basis TEXT        NOT NULL CHECK (identity_basis IN ('reference_list', 'user_declared')),
  identity_evidence     TEXT        NOT NULL CHECK (identity_evidence IN ('isin', 'symbol_and_period', 'symbol_only_confirmed')),
  identity_confirmed_at TIMESTAMPTZ NOT NULL,   -- when you confirmed it in an import preview
  notes          TEXT        CHECK (length(notes) <= 500),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_price_instruments_user_id UNIQUE (user_id, id),
  CONSTRAINT chk_price_instruments_period CHECK (delisted_on IS NULL OR listed_on IS NULL OR delisted_on > listed_on),
  CONSTRAINT chk_price_instruments_delisted CHECK (status <> 'delisted' OR delisted_on IS NOT NULL),
  CONSTRAINT chk_price_instruments_listed CHECK (status <> 'listed' OR delisted_on IS NULL)
);
CREATE UNIQUE INDEX uq_price_instruments_isin ON price_instruments (user_id, isin) WHERE isin IS NOT NULL;
-- The same ticker may be two companies at different times: unique per listing start
-- (overlapping periods for the same ticker are refused by the API, which can compare ranges).
CREATE UNIQUE INDEX uq_price_instruments_symbol_period ON price_instruments (user_id, symbol, coalesce(listed_on, DATE '1900-01-01'));

-- The price-specific details of one import (the generic record is import_batches, dataset 'price_history').
CREATE TABLE price_imports (
  import_batch_id INTEGER     PRIMARY KEY,
  user_id         INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  source_id       INTEGER     NOT NULL,
  mode            TEXT        NOT NULL CHECK (mode IN ('add_missing', 'correction')),
  adjustment      TEXT        NOT NULL CHECK (adjustment IN ('as_traded', 'source_adjusted')),
  date_format     TEXT        NOT NULL CHECK (date_format IN ('iso', 'ymd_slash', 'dmy', 'mdy')),
  rules_version   SMALLINT    NOT NULL CHECK (rules_version >= 1),
  calendar        JSONB       NOT NULL CHECK (jsonb_typeof(calendar) = 'object'),
  first_date      DATE        NOT NULL,
  last_date       DATE        NOT NULL,
  bars            INTEGER     NOT NULL CHECK (bars >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_price_imports_user_batch UNIQUE (user_id, import_batch_id),
  CONSTRAINT uq_price_imports_user_batch_source UNIQUE (user_id, import_batch_id, source_id),
  CONSTRAINT fk_price_imports_batch FOREIGN KEY (user_id, import_batch_id) REFERENCES import_batches (user_id, id),
  CONSTRAINT fk_price_imports_source FOREIGN KEY (user_id, source_id) REFERENCES price_sources (user_id, id),
  CONSTRAINT chk_price_imports_dates CHECK (last_date >= first_date)
);
CREATE INDEX idx_price_imports_source ON price_imports (user_id, source_id, created_at, import_batch_id);

-- One imported daily bar, exactly as the file gave it. Never updated; removed only by undoing its import.
CREATE TABLE imported_price_bars (
  id              BIGINT        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         INTEGER       NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  import_batch_id INTEGER       NOT NULL,
  source_id       INTEGER       NOT NULL,
  instrument_id   INTEGER       NOT NULL,
  bar_date        DATE          NOT NULL,
  open            NUMERIC(18,4) CHECK (open > 0),
  high            NUMERIC(18,4) CHECK (high > 0),
  low             NUMERIC(18,4) CHECK (low > 0),
  close           NUMERIC(18,4) NOT NULL CHECK (close > 0),
  volume          NUMERIC(20,0) CHECK (volume >= 0),
  -- The bar's source is its import's source (composite key: they can't disagree).
  CONSTRAINT fk_imported_price_bars_import FOREIGN KEY (user_id, import_batch_id, source_id) REFERENCES price_imports (user_id, import_batch_id, source_id),
  CONSTRAINT fk_imported_price_bars_instrument FOREIGN KEY (user_id, instrument_id) REFERENCES price_instruments (user_id, id),
  -- One bar per import, instrument and day; several imports / sources may hold the same day.
  CONSTRAINT uq_imported_price_bars_batch_day UNIQUE (import_batch_id, instrument_id, bar_date),
  CONSTRAINT chk_imported_price_bars_range CHECK (
    (high IS NULL OR low IS NULL OR low <= high)
    AND (high IS NULL OR (close <= high AND (open IS NULL OR open <= high)))
    AND (low  IS NULL OR (close >= low  AND (open IS NULL OR open >= low)))
  )
);
-- Main read: one instrument's series from one source over a date range.
CREATE INDEX idx_imported_price_bars_series ON imported_price_bars (user_id, instrument_id, source_id, bar_date, import_batch_id);
CREATE INDEX idx_imported_price_bars_batch ON imported_price_bars (user_id, import_batch_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['price_sources', 'price_instruments', 'price_imports', 'imported_price_bars'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, DELETE ON price_sources TO pfm_app;
GRANT UPDATE (name, kind, url, notes, archived_at) ON price_sources TO pfm_app;
GRANT SELECT, INSERT, DELETE ON price_instruments TO pfm_app;
GRANT UPDATE (name, isin, listed_on, delisted_on, status, notes) ON price_instruments TO pfm_app;
GRANT SELECT, INSERT ON price_imports TO pfm_app;            -- an import's details are never edited or deleted
GRANT SELECT, INSERT, DELETE ON imported_price_bars TO pfm_app; -- no UPDATE: bars are immutable
```

**Columns that hold JSON:**
- `price_imports.calendar` stores the trading calendar used for validation, for example `{"tradingWeekdays":[0,1,2,3,4],"holidays":[],"version":1}`.
- No other column in 0098 holds JSON.

### B2. `0099_strategy_lab`

```sql
-- A strategy: its rules as a versioned JSON definition (validated by the API with a strict schema).
CREATE TABLE strategies (
  id                 INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  name               TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  description        TEXT        CHECK (length(description) <= 500),
  definition         JSONB       NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND pg_column_size(definition) <= 32768),
  definition_version SMALLINT    NOT NULL CHECK (definition_version >= 1),
  revision           INTEGER     NOT NULL DEFAULT 1 CHECK (revision >= 1),
  archived_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_strategies_user_id UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX uq_strategies_name ON strategies (user_id, lower(btrim(name))) WHERE archived_at IS NULL;
CREATE INDEX idx_strategies_user_updated ON strategies (user_id, updated_at DESC, id DESC);

-- A saved backtest: an immutable record of exactly what ran, on what, and what came out.
CREATE TABLE strategy_experiments (
  id                      INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                 INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  strategy_id             INTEGER     NOT NULL,
  strategy_revision       INTEGER     NOT NULL CHECK (strategy_revision >= 1),
  strategy_snapshot       JSONB       NOT NULL CHECK (jsonb_typeof(strategy_snapshot) = 'object' AND pg_column_size(strategy_snapshot) <= 32768),
  name                    TEXT        CHECK (length(name) <= 120),
  notes                   TEXT        CHECK (length(notes) <= 500),
  -- What it ran on
  data_source             TEXT        NOT NULL CHECK (data_source IN ('imported', 'provider')),
  source_id               INTEGER,
  provider_id             TEXT        CHECK (provider_id ~ '^[a-z0-9_]{1,30}$'),
  instruments             JSONB       NOT NULL CHECK (jsonb_typeof(instruments) = 'array' AND jsonb_array_length(instruments) BETWEEN 1 AND 50),
  period_from             DATE        NOT NULL,
  period_to               DATE        NOT NULL,
  split_date              DATE,
  assumptions             JSONB       NOT NULL CHECK (jsonb_typeof(assumptions) = 'object'),
  calendar                JSONB       NOT NULL CHECK (jsonb_typeof(calendar) = 'object'),
  adjustments             JSONB       NOT NULL CHECK (jsonb_typeof(adjustments) = 'array'),
  data_coverage           JSONB       NOT NULL CHECK (jsonb_typeof(data_coverage) = 'object'),
  data_as_of              TIMESTAMPTZ NOT NULL,
  price_basis             TEXT        NOT NULL CHECK (price_basis IN ('as_traded_app_adjusted', 'source_adjusted')),
  adjustment_rule_version SMALLINT    NOT NULL CHECK (adjustment_rule_version >= 1),
  -- How it ran
  engine_version          TEXT        NOT NULL CHECK (engine_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  data_rules_version      SMALLINT    NOT NULL CHECK (data_rules_version >= 1),
  resolution_rule_version SMALLINT    NOT NULL CHECK (resolution_rule_version >= 1),
  -- Integrity seals (SHA-256, hex)
  input_hash              TEXT        NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  data_fingerprint        TEXT        NOT NULL CHECK (data_fingerprint ~ '^[0-9a-f]{64}$'),
  result_hash             TEXT        NOT NULL CHECK (result_hash ~ '^[0-9a-f]{64}$'),
  -- What came out
  status                  TEXT        NOT NULL CHECK (status IN ('completed', 'insufficient_data')),
  results                 JSONB       NOT NULL CHECK (jsonb_typeof(results) = 'object' AND pg_column_size(results) <= 2097152),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_strategy_experiments_user_id UNIQUE (user_id, id),
  CONSTRAINT chk_strategy_experiments_period CHECK (period_to > period_from),
  CONSTRAINT chk_strategy_experiments_split CHECK (split_date IS NULL OR (split_date > period_from AND split_date <= period_to)),
  CONSTRAINT chk_strategy_experiments_source CHECK (
    (data_source = 'imported' AND source_id IS NOT NULL AND provider_id IS NULL)
    OR (data_source = 'provider' AND source_id IS NULL AND provider_id IS NOT NULL)
  ),
  -- An experiment keeps its strategy and its source: those can be archived, not deleted, while it exists.
  CONSTRAINT fk_strategy_experiments_strategy FOREIGN KEY (user_id, strategy_id) REFERENCES strategies (user_id, id),
  CONSTRAINT fk_strategy_experiments_source FOREIGN KEY (user_id, source_id) REFERENCES price_sources (user_id, id)
);
CREATE INDEX idx_strategy_experiments_user_created ON strategy_experiments (user_id, created_at DESC, id DESC);
CREATE INDEX idx_strategy_experiments_strategy ON strategy_experiments (user_id, strategy_id);
CREATE INDEX idx_strategy_experiments_source ON strategy_experiments (user_id, source_id) WHERE source_id IS NOT NULL;

-- Every import an experiment's data was resolved from (blocks undoing any of them while it exists).
CREATE TABLE strategy_experiment_sources (
  user_id         INTEGER NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  experiment_id   INTEGER NOT NULL,
  import_batch_id INTEGER NOT NULL,
  PRIMARY KEY (experiment_id, import_batch_id),
  CONSTRAINT fk_strategy_experiment_sources_experiment FOREIGN KEY (user_id, experiment_id) REFERENCES strategy_experiments (user_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_strategy_experiment_sources_import FOREIGN KEY (user_id, import_batch_id) REFERENCES price_imports (user_id, import_batch_id)
);
CREATE INDEX idx_strategy_experiment_sources_import ON strategy_experiment_sources (user_id, import_batch_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['strategies', 'strategy_experiments', 'strategy_experiment_sources'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, UPDATE, DELETE ON strategies TO pfm_app;
GRANT SELECT, INSERT, DELETE ON strategy_experiments TO pfm_app;
GRANT UPDATE (name, notes) ON strategy_experiments TO pfm_app;   -- what ran and what came out never change
GRANT SELECT, INSERT ON strategy_experiment_sources TO pfm_app;  -- removed only with its experiment
```

### B3. Reproducibility: more than a fingerprint

Re-running a saved experiment must reproduce the same bars, rules and engine behaviour, or say exactly what differs. Each experiment stores:

| What could change later | How it's kept for the experiment |
|---|---|
| **Price data** | Two things together. (1) `strategy_experiment_sources` lists every import the series was resolved from; those imports' bars can't be removed (undo refused) and are never updated (no UPDATE grant), and a later import isn't on the list, so it can't affect the re-run. (2) `data_as_of` and `resolution_rule_version` re-apply the same series rule to that same list. |
| **Data source** | `data_source` plus `source_id` (or `provider_id`). One source per run; sources can't be deleted while used. |
| **Instruments** | `instruments`: a snapshot of each instrument's id, symbol, name, ISIN, listing and delisting dates and identity basis, as they were at run time. Later edits don't change the experiment. |
| **Strategy rules** | `strategy_snapshot` (full copy) plus `strategy_revision`. Edits make a new revision and never touch a saved experiment. |
| **Assumptions** | `assumptions`: capital, fees, slippage, execution timing, sizing, maximum positions, re-entry, risk-free rate if used |
| **Period and split** | `period_from`, `period_to`, `split_date` |
| **Calendar** | `calendar`: trading weekdays, any holidays, and a calendar version, as used |
| **Price basis** | `price_basis` (one basis for the whole run, A9) and `adjustment_rule_version` |
| **Corporate-action adjustments** | `adjustments`: every factor actually applied (instrument, date, factor, kind, source record), so later edits to your corporate actions don't change it |
| **Data-handling rules** | `data_rules_version`: gaps, suspensions, delisting closes, indicator availability, execution on missing days |
| **Engine** | `engine_version` (semantic version). The engine is a pure function: decimal arithmetic; no clock, randomness, network or locale. Each released version's behaviour is kept runnable; changing the behaviour means a new version, never an edit in place. |
| **Seals** | `input_hash`: SHA-256 of the canonical JSON of everything above except the bars. `data_fingerprint`: SHA-256 of the resolved bars in instrument/date order, all fields, fixed decimal text. `result_hash`: SHA-256 of the canonical results. |

**Re-run procedure:**
1. Load the listed imports, re-resolve the series with the stored rule version, and apply the stored adjustments and calendar.
2. Recompute the data fingerprint and the input hash. **If either differs, the re-run stops** and says which part changed. It never shows results from different inputs as a reproduction.
3. Run the stored engine version. If that version is no longer runnable, the page says so and shows the stored snapshot only.
4. Compare `result_hash`. It must be **identical**; a test will check this for every engine version kept.
5. The stored `results` stay the record; a re-run never overwrites them.

### B4. Deletion, archiving and retention

| Object | Delete | Archive | Blocked when | Account deletion |
|---|---|---|---|---|
| Price source | Only if it has no imports and no experiments | Yes (hidden from new imports and runs; data kept) | Any import or experiment uses it (foreign key) | Removed |
| Instrument | Only if it has no bars | Not needed (no bars = deletable) | Any bar uses it (foreign key) | Removed |
| Import (`import_batches` + `price_imports`) | Never deleted; **undo** removes its bars and marks it undone | n/a | Undo refused while an experiment lists it | Removed |
| Imported bar | Only by undoing its import | n/a | (as above) | Removed |
| Strategy | Only if it has no experiments | Yes (hidden from the builder; experiments kept) | Any experiment uses it (foreign key) | Removed |
| Experiment | Yes (your choice); its source links go with it | n/a | Never | Removed |

- **Account deletion:** cascades from `users` to every table above. The composite foreign keys between those tables use the default `NO ACTION`, which is checked at the end of the statement, so the cascade completes.
- **Retention:** kept until you delete them. Nothing expires automatically.
- **Per-account caps,** enforced by the API with a clear message:

| Item | Cap |
|---|---|
| Price sources | 20 |
| Instruments | 500 |
| Stored bars | 300,000 |
| Active strategies | 50 |
| Experiments | 200 |

### B5. Backup and verification plan (for whenever you approve applying)

**Before:**
1. Confirm no news refresh is running. The log line "News sources refreshed" marks the end of one, and the next starts 20 minutes later.
2. Stop dev. Confirm ports 4000 and 5173 are free and no repo `node` process remains.
3. Copy `apps/api/data/pfm` to a new `pfm.backup-before-<migration>-<timestamp>`, never overwriting an existing backup.
4. Check that the copy has the same file count and size, and that it opens.
5. Record the counts:

| Group | Counts |
|---|---|
| Accounts and money | users, wallets, income, expenses, transfers |
| Investments | investment transactions, prices, assets |
| Other | gold, notifications |
| XP | XP transactions, XP rules, total XP |
| News | market news |
| Schema | migration count |

**Rehearsal on a throwaway copy:**
1. Apply the migration to a copy with the migrate CLI.
2. Run the checks below on the copy.
3. Run the rollback on the copy, and check the schema returns to its previous state.
4. Run the full test suite, which builds a fresh database with all migrations.

**Apply:** apply to the live local database with the migrate CLI while dev is stopped. **Never in production;** that's a separate decision.

**Verify after:**

| Check | Expected |
|---|---|
| Migration count | +1, with the right id last |
| New tables | Exist with the planned columns |
| Row Level Security | Enabled on each new table (`pg_class.relrowsecurity`) |
| Policies | `tenant_isolation` present (`pg_policies`) |
| Grants | `pfm_app` has exactly the planned privileges (`has_table_privilege` / `has_column_privilege`) |
| Recorded counts | Identical to the "before" counts |
| App | Starts and `/api/health` returns 200. A second test account can't read the first account's rows. |

**Rollback** (in a transaction, after a fresh backup, with dev stopped):

```sql
-- 0099
DROP TABLE strategy_experiment_sources;
DROP TABLE strategy_experiments;
DROP TABLE strategies;
DELETE FROM schema_migrations WHERE id = '0099_strategy_lab';
-- 0098 (only after 0099 is rolled back)
DROP TABLE imported_price_bars;
DROP TABLE price_imports;
DROP TABLE price_instruments;
DROP TABLE price_sources;
UPDATE import_batches SET status = 'undone', undone_at = now() WHERE dataset = 'price_history' AND status <> 'undone';
DELETE FROM schema_migrations WHERE id = '0098_price_history';
```

- **Data loss:** rollback loses the saved strategies, experiments and imported prices, so they would be exported first if any exist.
- **Nothing else changes:** no existing table was altered.
- **Compatibility:** the constructs used (composite foreign keys, partial and expression unique indexes, Row Level Security, column grants) are the ones migrations 0017–0097 already use.

---

## C. Not decided here (comes with the Step G engine design)

These will be specified for approval before the engine is built:
- the strategy definition's JSON schema
- execution rules: signal on day t's close, filled at the next bar's open (or close without an open), never the same bar
- fee and slippage model
- position sizing
- metric formulas: total and annualized return, maximum drawdown, win rate, profit factor; Sharpe only with enough daily returns and a stated risk-free rate
- out-of-sample split rules
- the comparison view
