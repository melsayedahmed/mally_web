# Scanner XP: proposed migration (cancelled)

Status: **cancelled on 2026-11-07. The scanner awards no XP.** The SQL below was never created as a migration file or run anywhere, and `xp_rules` is unchanged. The proposal is kept only as a record of what was considered. Do not implement it unless it is approved again.

What stays true without it:
- The scanner, its signal detail page, watching a stock and saving a note award no XP of their own, and show no XP buttons, counters or messages.
- A note saved from the scanner is an ordinary decision-journal entry. The existing stock-market tasks count journal entries of 20 characters or more (`t_journal_entry`, `c_journal_three`, `a_first_journal`) exactly as they did before. That is the existing global reward, unchanged.
- The test `market scanner > its actions award no XP` in `apps/api/test/investment-intelligence.test.ts` checks this.

Date: 2026-11-07.

## 1. Why a migration is needed

XP is configured in the `xp_rules` table and awarded only through `award_xp(action, …)`.

- `award_xp()` reads the points, scope and caps from that table, never from the caller. An action with no row there earns 0.
- The app's database role can only read `xp_rules`.

So each new scanner reward needs one row added to `xp_rules`, and only a migration can add it. No new table, column or function is needed. `award_xp()` already provides everything the rules below rely on:

- a duplicate key per action (`once`, `daily`, `period`)
- daily and monthly caps
- a per-user lock, so concurrent clicks are decided one at a time
- a record of refused attempts (`xp_denials`)
- levels, leagues and milestone bonuses, through the existing triggers

The scanner itself needs no migration and is already built.

## 2. Your suggested rewards, mapped to the existing design

| Your suggestion | Proposed rule | XP | Scope and limits | Earned when |
|---|---|---:|---|---|
| Manually run a market scan | `scanner_scan_run` | 5 | Once a day | You press "Scan again", the scan succeeds, and at least one stock was scanned. Opening the page or reloading it earns nothing |
| Open and review a signal | `scanner_signal_reviewed` | 3 | Once per signal (key: stock, rule, price date); at most 5 a day | You press "Mark as reviewed" on a signal that the server has confirmed still exists. Opening the detail page earns nothing |
| Add a stock to the watchlist | `scanner_stock_watched` | 2 | Once per stock; at most 3 a day and 20 a month | The stock is added from the scanner's watch form, in the same transaction |
| Add a note to a signal | **No new rule** (section 3) | — | — | — |
| Review a previous signal outcome | `scanner_outcome_reviewed` | 5 | Once per past signal; at most 2 a day | You press "Mark as reviewed" on a past signal that the server has confirmed is in the recalculated history |
| Complete the daily signal review | `scanner_daily_review` | 10 | Once a day | You press "Finish today's review" after reviewing every current signal, or 5 of them if there are more (the daily cap) |

The daily maximum from the scanner is 46 XP (5 + 15 + 6 + 10 + 10).

**Rules that hold for all of them:**
- **Nothing for reads:** no XP for page visits, reloads, rescans beyond the first, or reading the API. Background work earns nothing, and none exists anyway, because signals are calculated when you open the page.
- **Same transaction:** XP is awarded in the same database transaction as the action, as the daily stock-price reward already does. If the action fails, nothing is awarded.
- **No repeat rewards:** reviewing the same signal again hits its duplicate key and earns nothing. The daily scopes and caps also act as cooldowns.
- **One XP system:** the same balance, levels, history, leagues and milestone bonuses, with no separate XP. Existing rules are unchanged.

**Why "period" scope instead of a per-record reference:** `per_ref` checks the record against a fixed list of tables inside `award_xp()`. Using it would mean replacing that whole function in the migration. The `period` scope gives the same once-per-key guarantee with a short key, for example `12345.3.20261107` for stock 12345, rule 3, price date 2026-11-07. That keeps the migration to added rows only.

## 3. Notes: why no new rule

Notes are saved in the existing decision journal. A journal entry already counts toward the existing stock-market tasks: `t_journal_entry`, `c_journal_three` and `a_first_journal`.

A separate "note on a signal" reward would pay twice for the same record. That conflicts with "do not introduce conflicting rules", so I recommend notes earn only through those existing rules.

If you still want a separate reward, the option is `scanner_signal_note` (3 XP, once per journal entry, at most 3 a day, at least 10 characters). It would still be a second reward for the same note.

## 4. Proposed SQL

`0097_scanner_xp` (the next free number; re-check before creating it).

```sql
INSERT INTO xp_rules (action, xp, category, scope, cap_group, daily_cap, monthly_cap, enabled) VALUES
  ('scanner_scan_run',         5, 'investing', 'daily',  NULL, NULL, NULL, true),
  ('scanner_signal_reviewed',  3, 'investing', 'period', NULL, 5,    NULL, true),
  ('scanner_stock_watched',    2, 'investing', 'period', NULL, 3,    20,   true),
  ('scanner_outcome_reviewed', 5, 'investing', 'period', NULL, 2,    NULL, true),
  ('scanner_daily_review',    10, 'investing', 'daily',  NULL, NULL, NULL, true)
ON CONFLICT (action) DO NOTHING;
```

**Effect:**
- Five rows are inserted into a configuration table.
- No existing row, table, constraint, function or user record changes.
- Running it twice changes nothing (`ON CONFLICT DO NOTHING`).

**Rolling it back:**
- **To stop awards:** `UPDATE xp_rules SET enabled = false WHERE action LIKE 'scanner\_%'` (through a follow-up migration). `award_xp()` then returns 0 for these actions, and XP already earned stays, so totals and levels stay consistent.
- **Not recommended:** deleting the rows or the earned XP, because that would make the totals disagree with the history. Any such change would need your explicit approval.
- **Migrations themselves** are forward-only, and an applied file is never edited.

## 5. Order of work after approval

1. **Rehearsal:** write the migration file and apply it to a throwaway copy of your local database, with no server running against the copy. Confirm the five rows and that nothing else changed.
2. **Your local database:** stop dev, confirm the ports are free, back up `pfm`, apply the migration, then check the row counts against the backup.
3. **Code:**
   - Add the four endpoints for the explicit actions, and the watch endpoint, which reuses `addAsset`.
   - Each one awards XP in the same transaction as its action.
   - Show "+N XP" after an eligible action.
   - Add labels to the XP catalogue (`packages/shared/src/gamification/catalog.ts`).
4. **Tests:**
   - Exact XP once per key, with repeats earning nothing.
   - Daily and monthly caps.
   - Parallel clicks award once.
   - Reading the page, reloading and rescanning earn nothing.
   - A signal that no longer exists can't be rewarded.
   - Another account's stock is refused.
   - Disabling a rule stops its awards.
5. **Production:** a push to `main` auto-migrates, so it needs your explicit approval and a verified production backup first.

## 6. Questions for you

1. Approve the five rules, points and caps as proposed?
2. Notes: no separate reward (recommended), or add `scanner_signal_note`?
3. Should rewards need the explicit "Mark as reviewed" and "Finish today's review" buttons (recommended, since opening a page never earns XP), or should opening a signal's detail count as reviewing it?
