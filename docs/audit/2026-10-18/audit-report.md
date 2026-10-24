# System Audit and Implementation Roadmap — 18 October 2026

Personal Finance Management System (`main` at `934a4bc`). Read-only audit: no application code, data or configuration was changed. Machine-readable backlog: [`backlog.json`](backlog.json), [`backlog.csv`](backlog.csv) (ClickUp-importable).

## 1. Executive summary

**Overall:** the foundations are strong. Authentication is on by default, every data route runs as the signed-in user under PostgreSQL Row Level Security, admin routes fail closed, money uses decimal arithmetic end to end, and the AI assistant cannot execute an operation without a pending → confirmed transition (or an opt-in, low-risk, exact match). 1,635 tests pass.

**No P0 (critical) issue was found.** Nothing found lets one user reach another user's data or move money without the user's action.

**What needs attention first (P1):**

| # | Issue | Why it matters |
|---|---|---|
| AUD-01 | Credit-card routes accept a client-supplied `?date=` as "today", and a read with a future date permanently closes statements and locks purchases (verified on a throwaway database). | Irreversible corruption of the user's own card history from one request. |
| AUD-02a/b | A paused card, or a card over its "block" limit, can still be charged through the expenses screen, gold purchases and transfers. | Card figures include spending the card's own rules forbid. |
| AUD-03 | No CI. The PostgreSQL-only concurrency tests have never run anywhere; `main` is pushed directly. | Race conditions and regressions in money paths are unguarded. |
| AUD-04 | Production migrations run on the first request after a deploy, with no automatic backup; 0054–0056 are pending in production now. | A failed migration takes the whole API down with no restore point. |
| AUD-05 | Income, association payments, loans/debts and certificates have no duplicate-submission protection (expenses, transfers, gold and investments do). | A retry records the same money twice. |

**What is missing:** a single overdraft rule (AUD-06), reversal with history for everyday transactions (AUD-07), a complete data export (AUD-09), CI/E2E tests (AUD-03, AUD-14), an operations runbook (AUD-04, AUD-15, AUD-16).

**What to remove or merge:** the hard-delete paths that bypass the new reversals (AUD-22): `DELETE /api/transfers/:id` on a card repayment, and the two delete endpoints the web app no longer calls. Nothing else is recommended for removal; no dead modules were found (1 `any` outside tests, no TODO/FIXME).

## 2. Architecture overview (verified)

| Layer | What it is | Key facts verified |
|---|---|---|
| `packages/shared` | Engine, zod schemas, types (≈ shared by API and web) | Decimal money (`Money`, `FinanceDecimal`); no `parseFloat`; CSV cells neutralised against formula injection (`engine/monthly-report.ts toCsv`). |
| `apps/api` | Fastify; PGlite locally, PostgreSQL in production; 27 route files, 38 services, 56 migrations | Global auth hook (`app.ts:174`), per-request tenant transaction with RLS (`app.ts:196-223`), commit only on < 400, admin fail-closed (`app.ts:199`), Origin / `Sec-Fetch-Site` CSRF check (`app.ts:156`), host allow-list, rate limits per user/IP, scrypt passwords, hashed session tokens, `HttpOnly; SameSite=Strict; Secure` cookie scoped to `/api`. |
| `apps/web` | React + TanStack Query, Arabic RTL only (`index.html lang="ar" dir="rtl"`) | One 1,685 KB bundle (424 KB gzip), no lazy routes. |
| Deploy | Vercel Build Output: static web + one Node function (`maxDuration` 60 s), daily cron 05:00 UTC → `/api/internal/daily-jobs` (Bearer `CRON_SECRET`, 404 otherwise) | Strict CSP and security headers; migrations applied on first request (`bootstrap.ts:35`). |
| Ledger model | `wallet_movements` view derives balances from source tables (expenses, income, transfers, gold rows, settlements, certificates, payouts, investment funding) | A record and its wallet effect are one row → no drift between them. Card = a wallet of type `card`; card payments = transfers into it, allocated oldest-due-first by the engine. |

## 3. Modules audited

Wallets & transfers (fees) · Income & expenses (fees, recurring) · Budgets · Associations (partial payments, reversals, payouts, turns) · Credit cards (statements, installment plans, interest, payments, reversals) · Gold (purchases, per-piece sales, report) · Certificates · Loans & debts · Investments / stock market (portfolios, subscriptions, rights, dividends, insights, rewards) · Savings clouds · Dashboard & monthly report · Import / export · AI assistant · Gamification · Notifications / push / email · Platform administration · Auth & sessions · Deployment & migrations.

Depth: security, ledger, cards, associations, gold, AI, migrations, deployment and exports were traced in code; investments, clouds, gamification and admin were checked at the integration points (dashboard, report, export, admin totals) and through their existing tests, not line by line. Admin was audited in depth earlier (commit `2e8649e`).

## 4. Findings register

Verified = seen in code and, where stated, reproduced. Potential = plausible risk needing the investigation task.

| ID | Finding | Area | Status | Severity | Task |
|---|---|---|---|---|---|
| F-01 | Client `?date=` is "today" on all card routes; future dates close statements and lock charges permanently (probe: 2026-10-20 cycle closed on 2026-10-18, 100.00 purchase locked). | Data integrity | Verified (reproduced) | High | AUD-01 |
| F-02 | Disabled card keeps an active wallet; spending through other screens is accepted. | Financial | Verified (code) | High | AUD-02a |
| F-03 | Over-limit "block" enforced only on card-page purchases. | Financial | Verified (code) | High | AUD-02b |
| F-04 | No CI; PostgreSQL concurrency tests never run (`runIf(TEST_DATABASE_URL)`). | Testing | Verified | High | AUD-03 |
| F-05 | Migrations auto-apply in production on first request; no automatic backup. | Operations | Verified | High | AUD-04 |
| F-06 | No idempotency key for income, association payments, loans/debts, certificates. | Data integrity | Verified (schemas) | High | AUD-05 |
| F-07 | Two overdraft rules (some outflows check funds, others allow negative). | Financial | Verified (code) | Medium | AUD-06 |
| F-08 | Everyday records are hard-deleted (history only in `audit_log`, not user-visible). | Functional / audit | Verified | Medium | AUD-07 |
| F-09 | Deleting an association removes its payments and reversal records. | Data integrity | Verified | Medium | AUD-08 |
| F-10 | Export omits associations, cards, loans/debts, investments, clouds. | Functional | Verified | Medium | AUD-09 |
| F-11 | Daily job processes all users sequentially within 60 s. | Performance | Verified (code); impact unmeasured | Medium | AUD-10 |
| F-12 | Single 1.68 MB JS bundle, no route splitting. | Performance | Verified | Medium | AUD-11 |
| F-13 | npm audit: 4 critical (dev/test tooling), 3 moderate (incl. runtime `exceljs → uuid`), 1 low. | Security | Verified | Medium | AUD-12 |
| F-14 | Wallet total nets card debt without saying so. | UX | Verified | Low | AUD-13 |
| F-15 | No E2E tests in the repo; no coverage measurement. | Testing | Verified | Medium | AUD-14, AUD-17 |
| F-16 | Production DB pooling / connection budget unknown (pool 3 per instance). | Operations | Potential | Medium | AUD-15 |
| F-17 | No scheduled backup / tested restore. | Operations | Potential (production not visible) | Medium | AUD-16 |
| F-18 | Card GET requests write statements (reads with side effects). | Architecture | Verified | Low | AUD-18 |
| F-19 | "Installment paid" notice not re-sent after reverse + re-pay. | Functional | Verified (code) | Low | AUD-19 |
| F-20 | AI: user-entered text reaches prompts; no injection tests for direct execution. | Security | Potential | Low | AUD-20 |
| F-21 | Tablet widths and screen-reader use not verified; disabled-action reasons only in `title`. | UX | Partly verified | Low | AUD-21 |
| F-22 | Hard-delete paths bypass reversals (transfers screen on card repayments; unused delete endpoints). | Data integrity | Verified | Medium | AUD-22 |

**Checked and found sound (no task):** SQL built with parameters, sort columns whitelisted (`transactions.repo.ts`); no `dangerouslySetInnerHTML`; error handler returns generic 500s; CSV/XLSX exports not formula-executable; wallets can be archived only at zero balance; net position counts card debt once (through card wallets); investment funding and gold purchases move money out of wallets (no double count); admin write actions logged (`logSecurityEvent`); cron endpoints return 404 without the secret; AI actions locked, expiring, single-execution, tenant-scoped; migrations checksummed and advisory-locked.

## 5. Prioritised backlog

23 tasks: 0 × P0, 6 × P1 (AUD-01, 02a, 02b, 03, 04, 05 — AUD-05 splits into four sub-tasks), 12 × P2, 5 × P3. Full fields for each task below; the same data is in `backlog.json` / `backlog.csv`.

| ID | Title | P | Category | Type | Effort | Depends on |
|---|---|---|---|---|---|---|
| AUD-01 | Stop client-supplied "today" (?date=) from closing card statements early | P1 | Data Integrity | Bug | S | — |
| AUD-02a | A paused (disabled) card must refuse new spending from every screen | P1 | Financial Accuracy | Bug | S | — |
| AUD-02b | Apply the card's over-limit policy to every outflow on a card wallet | P1 | Financial Accuracy | Bug | S | AUD-02a |
| AUD-03 | Continuous integration: typecheck, lint, tests and a PostgreSQL run on every push | P1 | Testing | Infrastructure | M | — |
| AUD-04 | Run production migrations as an explicit, backed-up deploy step (not on first request) | P1 | Operations | Infrastructure | M | AUD-03, AUD-16 |
| AUD-05 | Duplicate-submission protection (requestId) for the money operations that lack it | P1 | Data Integrity | Feature | M | AUD-03 |
| AUD-06 | Decide one overdraft rule for money leaving a wallet | P2 | Financial Accuracy | Investigation | S | — |
| AUD-07 | Reverse (keep history) instead of hard-deleting everyday money records | P2 | Functional Gap | Feature | L | AUD-06 |
| AUD-08 | Deleting an association erases its payment and reversal history | P2 | Data Integrity | Feature | S | — |
| AUD-09 | Complete the data export (associations, cards, loans/debts, investments, clouds, reversals) | P2 | Functional Gap | Feature | M | AUD-07, AUD-08 |
| AUD-10 | Make the daily job scale beyond a handful of accounts | P2 | Performance | Infrastructure | M | AUD-03 |
| AUD-11 | Split the web bundle by route | P2 | Performance | Refactor | S | AUD-14 |
| AUD-12 | Resolve dependency advisories (dev tooling critical, runtime exceljs/uuid moderate) | P2 | Security | Security Fix | S | AUD-03 |
| AUD-13 | Show cash and card debt separately in dashboard and report totals | P2 | UX | Feature | S | — |
| AUD-14 | Commit an end-to-end browser suite for the core money journeys | P2 | Testing | Feature | M | AUD-03 |
| AUD-15 | Verify production database connection limits and pooling | P2 | Operations | Investigation | S | — |
| AUD-16 | Backup and restore runbook with a tested restore | P2 | Operations | Infrastructure | S | AUD-15 |
| AUD-22 | Retire the hard-delete paths that bypass the new reversals | P2 | Data Integrity | Bug | S | — |
| AUD-17 | Measure test coverage for the shared engine and services | P3 | Testing | Infrastructure | S | AUD-03 |
| AUD-18 | Stop GET requests from writing card statements | P3 | Architecture | Refactor | M | AUD-01, AUD-10 |
| AUD-19 | "Installment paid" notice is never sent again after a reversal and a new payment | P3 | Functional Gap | Bug | XS | — |
| AUD-20 | AI assistant: prompt-injection tests for direct execution | P3 | Security | Investigation | S | — |
| AUD-21 | Tablet and accessibility pass (keyboard, screen reader, focus) | P3 | UX | Investigation | M | AUD-14 |

### AUD-01 — Stop client-supplied "today" (?date=) from closing card statements early

**P1** · Data Integrity · Bug · Effort S · Risk Low · Phase 1 · Depends on: none

- **Why this priority:** A single request can write permanent ledger records (statements, locked charges, billed installment lines) ahead of time; nothing in the UI needs it. Verified with a throwaway database. Not P0: it only affects the requesting user's own data and needs a hand-crafted request.
- **Evidence:**
  - apps/api/src/routes/credit-cards.routes.ts:35 todayOf() = validate(creditCardQuerySchema).date ?? today()
  - packages/shared/src/credit-cards/schemas.ts:143 creditCardQuerySchema = { date: isoDate.optional() } (no bound)
  - apps/api/src/services/credit-card.service.ts:221-300 syncCard() inserts credit_card_statements and assigns charges / plan lines for every cycle ending before "today"; statements are "written once, never change"
  - apps/web/src/features/credit-cards/hooks.ts never sends ?date (test-only hook live in production)
  - Also used by apps/api/src/routes/salary.routes.ts (read path; verify it writes nothing)
  - Probe (in-memory DB): GET /api/credit-cards/:id?date=2030-01-01 closed the 2026-10-20 cycle on 2026-10-18 and locked the 100.00 purchase (statementId 1, locked true)
- **Current behavior:** Any ISO date is accepted as "today" on every credit-card route (GET included). A future date closes the open cycle, creates statements and locks charges and installment lines permanently.
- **Expected behavior:** Production uses the server date only. Tests get a controllable clock without a public parameter (or the parameter is accepted only when it is not after the server date).
- **Impact:** Irreversible corruption of a user's own card history: purchases locked against edits, installment lines billed on the wrong statement, wrong due dates.
- **Approach:** Add a `now` / clock option to buildApp used by todayOf(); reject (400) or ignore ?date in production; keep tests working through the injected clock. Audit any existing statements whose period_end is after their created_at date (read-only report first; repair only with owner approval).
- **Acceptance criteria:**
  - A request with ?date later than the server date returns 400 (or is ignored) in production configuration
  - No credit_card_statements row can be created with period_end >= server date
  - Existing credit-card test suites pass using the injected clock
  - Read-only query lists any statements created before their period ended (expected: none)
- **Tests:** API: future ?date refused/ignored; statements unchanged; API: past ?date still read-only; Regression: credit-cards, card-statement-history, credit-card-installments suites
- **Risks / migration:** No schema change. A data check (read-only) for statements closed early; any repair is a separate, approved step.

### AUD-02a — A paused (disabled) card must refuse new spending from every screen

**P1** · Financial Accuracy · Bug · Effort S · Risk Low · Phase 1 · Depends on: none

- **Why this priority:** The card's own rule ("no new purchases") is bypassed through other modules, so card figures can include spending the user set the card to refuse.
- **Evidence:**
  - apps/api/src/services/credit-card.service.ts:729-730 setCardStatus(): card status -> disabled, but its wallet stays status 'active'
  - apps/api/src/services/guards.ts:27-50 requireWallet() only checks the wallet status and opening date
  - apps/api/src/services/expense.service.ts creates expenses on any usable wallet (no card status check)
- **Current behavior:** Expenses, gold purchases and transfers out can be recorded on a disabled card's wallet.
- **Expected behavior:** Any new outflow on a disabled card's wallet is refused with the card's message; repayments (inflows) still work.
- **Impact:** Card outstanding / available figures include spending the card was set to block.
- **Approach:** Central guard (e.g. assertCardAcceptsSpending(q, walletId, amount)) called from expense, gold, transfer-out and installment creation; reuse cardOfWallet().
- **Acceptance criteria:**
  - Expense, gold purchase and transfer-out on a disabled card wallet -> 422 with a clear Arabic message
  - Repayment to the disabled card still succeeds
  - Re-enabling the card allows spending again
- **Tests:** API: each outflow type on a disabled card; API: repayment allowed; Regression: credit-cards suite
- **Risks / migration:** None.

### AUD-02b — Apply the card's over-limit policy to every outflow on a card wallet

**P1** · Financial Accuracy · Bug · Effort S · Risk Medium · Phase 1 · Depends on: AUD-02a

- **Why this priority:** over_limit_policy = block is enforced only on purchases made from the card page; other screens can exceed the limit silently.
- **Evidence:**
  - apps/api/src/services/credit-card.service.ts:768-770 addPurchase(): limitUsed + amount > limit -> refused when policy = block
  - apps/api/src/services/expense.service.ts: no limit check for card wallets
  - apps/api/src/services/wallet.service.ts:66-75 assertWalletCovers() skips card wallets ("spends its credit line and is not checked here")
- **Current behavior:** Recording an expense, gold purchase or transfer out on a card wallet never checks the credit limit.
- **Expected behavior:** Same rule everywhere: block -> refuse with the available amount; warn -> allowed with a warning flag.
- **Impact:** Available credit can go negative without the warning or block the user configured.
- **Approach:** Extend the AUD-02a guard with the limit check using cardFigures (same formula as addPurchase); return the warning for "warn" policy.
- **Acceptance criteria:**
  - Over-limit expense on a "block" card -> 422 naming the available amount
  - "warn" card -> saved with overLimit flag
  - Limit computed with the existing cardFigures formula (no second formula)
- **Tests:** API: block / warn for expense, gold, transfer-out; Engine: no change to cardFigures
- **Risks / migration:** None.

### AUD-03 — Continuous integration: typecheck, lint, tests and a PostgreSQL run on every push

**P1** · Testing · Infrastructure · Effort M · Risk Low · Phase 1 · Depends on: none

- **Why this priority:** All verification currently happens on one Windows machine; the PostgreSQL-only concurrency tests have never run anywhere, and main is pushed directly.
- **Evidence:**
  - No .github/workflows (no CI of any kind)
  - apps/api/test/association-partial-payments.test.ts:159 it.runIf(!!process.env.TEST_DATABASE_URL) - true concurrency only on PostgreSQL; PGlite has one connection
  - Local runs in this session: 131 files, 1,635 passed, 1 skipped (PGlite only)
- **Current behavior:** Tests, typecheck, lint and build run only when invoked locally; disk space has repeatedly prevented the Docker PostgreSQL run.
- **Expected behavior:** Every push / PR runs `npm run verify` and the API suite against a real PostgreSQL service with TEST_DATABASE_URL set; main is protected.
- **Impact:** Regressions and race conditions in money paths can reach production unseen.
- **Approach:** GitHub Actions: Node 22, npm ci, typecheck, lint, vitest (PGlite), job 2 with postgres:17 service + TEST_DATABASE_URL, build:vercel. Branch protection on main.
- **Acceptance criteria:**
  - Workflow runs on push and PR
  - PostgreSQL job runs the runIf(TEST_DATABASE_URL) tests (no skips)
  - main requires a green run
- **Tests:** The workflow itself; a deliberately failing test on a branch blocks merge
- **Risks / migration:** None.

### AUD-04 — Run production migrations as an explicit, backed-up deploy step (not on first request)

**P1** · Operations · Infrastructure · Effort M · Risk Medium · Phase 1 · Depends on: AUD-03, AUD-16

- **Why this priority:** Schema changes reach production automatically on the first request of a new function instance; a failing or slow migration makes the whole API return 503 and there is no automatic backup.
- **Evidence:**
  - apps/api/src/bootstrap.ts:35 runMigrations(db) inside createApplication()
  - apps/api/src/vercel.ts start() - first request triggers it
  - scripts/build-vercel.mjs maxDuration 60 s
  - README.md:55 "migrations run automatically on the first request after a deploy ... take a backup"
  - apps/api/src/db/migrate.ts: advisory lock + checksum (safe against concurrent runs - good)
- **Current behavior:** Migrations 0054-0056 were pushed this week and will apply on the next request in production.
- **Expected behavior:** Deploy pipeline: backup or database branch -> `npm run db:migrate` -> deploy; the app at start only verifies the schema version and refuses to serve an older/newer schema.
- **Impact:** Full outage on a bad migration; no guaranteed restore point.
- **Approach:** CI deploy job (after AUD-03) runs db:migrate with the production DATABASE_URL after a Neon/Supabase branch or pg_dump; createApplication() checks schema_migrations instead of applying (keep auto-apply for local PGlite).
- **Acceptance criteria:**
  - Production start never executes DDL
  - A pending migration makes the deploy job fail before traffic shifts
  - A restore point exists for every migration run
- **Tests:** Integration: app start against a DB missing a migration -> clear error; Dry run of the deploy job on a staging branch
- **Risks / migration:** Process change only; existing checksums unchanged.

### AUD-05 — Duplicate-submission protection (requestId) for the money operations that lack it

**P1** · Data Integrity · Feature · Effort M · Risk Low · Phase 1 · Depends on: AUD-03

- **Why this priority:** A network retry or second tab records the same money twice; other modules already have the protection, these do not.
- **Evidence:**
  - Tables with a request_id unique index: expense_transactions, wallet_transfers, gold_transactions, credit-card charges/plans, investment_* (migrations)
  - No requestId in packages/shared/src/validation/schemas.ts: incomeCreateSchema (:223), repaymentCreateSchema (:429), associationPaymentCreateSchema (:612), loan/debt and certificate create schemas
  - Web protection is per form only (apps/web/src/features/settings/useEntityForm.ts "saving" ref)
- **Current behavior:** Income, association payments, loans/debts and their repayments, and certificate purchases/returns can be saved twice by a retry.
- **Expected behavior:** Each accepts an optional requestId; a repeat returns the first record and moves no money again.
- **Impact:** Double-counted income or payments in balances, reports and association progress.
- **Approach:** Split per module: (a) income, (b) association payments, (c) loans/debts + repayments, (d) certificates. Same pattern as gold: request_id UUID column + unique partial index (user_id, request_id) + lookup first + newRequestId() in the forms.
- **Acceptance criteria:**
  - Same requestId twice -> one record, one wallet movement, same response
  - Different types reusing one id -> 409
  - Forms send a requestId per opened form
- **Tests:** API per module: repeat, concurrent repeat (PostgreSQL job), cross-type reuse; Migration test: existing rows unchanged
- **Risks / migration:** Additive columns + partial unique indexes; no data change.

### AUD-06 — Decide one overdraft rule for money leaving a wallet

**P2** · Financial Accuracy · Investigation · Effort S · Risk Low · Phase 2 · Depends on: none

- **Why this priority:** Two rules coexist; users get different behaviour for the same wallet depending on the screen.
- **Evidence:**
  - assertWalletCovers() used by transfers, gold, associations, investments, savings clouds (apps/api/src/services/*)
  - Not used by expense.service.ts, settlement.service.ts (loans given, debt repayments), certificates.service.ts, recurring.service.ts, salary.service.ts
  - apps/api/src/services/wallet.service.ts:66-73 documents the current intent ("money kept apart" only)
- **Current behavior:** An expense or a loan can take a cash wallet negative; a transfer or gold purchase of the same amount is refused.
- **Expected behavior:** A documented product rule (e.g. never negative for cash/bank; optional per-wallet overdraft) applied by one guard.
- **Impact:** Inconsistent balances and confusing errors; negative cash balances are possible.
- **Approach:** Owner decision, then one guard used by every outflow (except card wallets, see AUD-02b).
- **Acceptance criteria:**
  - Written rule in README
  - Every outflow path covered by a test of that rule
- **Tests:** API: one test per outflow type
- **Risks / migration:** None (existing negative balances stay as history).

### AUD-07 — Reverse (keep history) instead of hard-deleting everyday money records

**P2** · Functional Gap · Feature · Effort L · Risk Medium · Phase 2 · Depends on: AUD-06

- **Why this priority:** Associations and card payments now keep reversed records; expenses, income, transfers, gold and certificates still disappear on delete (only a JSON copy in audit_log that no user can see).
- **Evidence:**
  - Hard deletes: DELETE FROM expense_transactions (7 places), income_transactions (5), wallet_transfers (2), gold_transactions (2), bank_certificates (1), association_payouts (1) in apps/api/src
  - audit_log trigger keeps a copy (migration 0001) but nothing reads it for users
- **Current behavior:** Deleting a transaction removes it from every list and report; the user has no record of what was removed or why.
- **Expected behavior:** A delete becomes "reverse" (row kept, marked, reason, excluded from totals) or at least a visible "deleted records" history.
- **Impact:** Lost financial history; hard to reconcile against bank statements.
- **Approach:** Split: (a) design note choosing per module between "reversal record table" (like 0056) and "reversed_at + filtered readers"; (b) expenses + income; (c) transfers (also fixes AUD-22); (d) gold purchases/sales.
- **Acceptance criteria:**
  - Each module: reversed record visible with date/amount/wallet/reason; balances and reports exclude it; cannot be reversed twice
- **Tests:** Per module: reversal, totals, duplicate reversal, isolation, migration
- **Risks / migration:** Additive tables/columns per module.

### AUD-08 — Deleting an association erases its payment and reversal history

**P2** · Data Integrity · Feature · Effort S · Risk Medium · Phase 2 · Depends on: none

- **Why this priority:** The new reversal records are deleted with their association.
- **Evidence:**
  - apps/api/src/repositories/associations.repo.ts deleteAssociation(): DELETE FROM association_payments (reversed rows included) and their expenses, then the association
- **Current behavior:** Delete removes the association, every payment (active and reversed) and their expenses.
- **Expected behavior:** An association with recorded payments is archived/cancelled (history kept); delete only when nothing was recorded.
- **Impact:** Loss of audit history the reversal feature was meant to keep.
- **Approach:** Add a "cancelled" flow (status already allows cancelled) that keeps payments; restrict hard delete to associations without payments.
- **Acceptance criteria:**
  - Association with payments cannot be hard-deleted; can be cancelled
  - Cancelled association keeps payments visible and stops reminders
- **Tests:** API: delete refused with payments; cancel keeps rows; reminders skip cancelled
- **Risks / migration:** None.

### AUD-09 — Complete the data export (associations, cards, loans/debts, investments, clouds, reversals)

**P2** · Functional Gap · Feature · Effort M · Risk Low · Phase 2 · Depends on: AUD-07, AUD-08

- **Why this priority:** The export is the user's copy of their data, but whole modules are missing from it.
- **Evidence:**
  - apps/api/src/import-export/export-data.ts tables: transactions, income, expenses, transfers, gold (purchases, sales), certificates, accounts, categories, income_sources
  - Missing: associations + payments + reversals, credit cards (purchases, plans, statements, payments, reversals), loans/debts + repayments, investments, savings clouds
- **Current behavior:** Exported files reconcile with wallets but not with card debt, association progress or investments.
- **Expected behavior:** Every module with financial records has an export table; totals reconcile with the dashboard.
- **Impact:** Incomplete backups and audits for users.
- **Approach:** One table per module using existing services (no second calculation); reversed records flagged in a status column.
- **Acceptance criteria:**
  - Export contains each module
  - Sums match the module screens for a seeded account
- **Tests:** API: export reconciliation test per module
- **Risks / migration:** None.

### AUD-10 — Make the daily job scale beyond a handful of accounts

**P2** · Performance · Infrastructure · Effort M · Risk Medium · Phase 3 · Depends on: AUD-03

- **Why this priority:** All users are processed one after another inside one 60-second function; growth will make the job time out mid-way.
- **Evidence:**
  - apps/api/src/routes/admin.routes.ts:207-258 daily-jobs runs snapshot, reminders, card reminders, leagues, market refresh, alerts, concentration, recurring, push, email sequentially
  - Per-user loops: reminders.service.ts, credit-card.service.ts creditCardReminders(), recurring.service.ts processAllDue()
  - scripts/build-vercel.mjs maxDuration: 60; cron 0 5 * * *
- **Current behavior:** Works for few users; job_runs records partial failures (good) but there is no resume or batching.
- **Expected behavior:** Work split into batches/steps that each finish well inside the limit and can resume.
- **Impact:** Missed reminders and recurring transactions as accounts grow.
- **Approach:** Per-step cron paths or a cursor-based batch (N users per call) with job_runs tracking progress; measure duration per step first.
- **Acceptance criteria:**
  - Each invocation < 30 s for 1,000 seeded accounts (staging)
  - A failed batch is retried without duplicating notifications or recurring transactions
- **Tests:** Integration: batch resume idempotency; load test on staging
- **Risks / migration:** Possibly a cursor column on job_runs (additive).

### AUD-11 — Split the web bundle by route

**P2** · Performance · Refactor · Effort S · Risk Low · Phase 3 · Depends on: AUD-14

- **Why this priority:** Every page ships in one file: slow first load on mobile data.
- **Evidence:**
  - apps/web/dist/assets/index-*.js 1,685 KB (424 KB gzip); vite warns about chunk size
  - apps/web/src/App.tsx: 0 uses of lazy()
- **Current behavior:** Login page downloads all modules (investments, admin, reports, charts).
- **Expected behavior:** Initial JS for login/dashboard < 200 KB gzip; other pages load on demand.
- **Impact:** Slower first paint, higher data use.
- **Approach:** React.lazy + Suspense per route group (admin, investments, reports, credit cards, gold); keep shared vendor chunk.
- **Acceptance criteria:**
  - Measured initial gzip size before/after
  - No route breaks (browser check of every route)
- **Tests:** Build size check in CI; E2E smoke of all routes
- **Risks / migration:** None.

### AUD-12 — Resolve dependency advisories (dev tooling critical, runtime exceljs/uuid moderate)

**P2** · Security · Security Fix · Effort S · Risk Medium · Phase 3 · Depends on: AUD-03

- **Why this priority:** Critical advisories are in development/test tools only (not in the deployed bundle); one moderate in a runtime dependency.
- **Evidence:**
  - npm audit: 4 critical (vitest, tinypool, concurrently -> shell-quote), 3 moderate (@vitest/mocker, exceljs -> uuid), 1 low (esbuild dev server on Windows)
  - exceljs is used at runtime for import/export (apps/api/src/import-export/writers.ts)
- **Current behavior:** Advisories open; npm suggests exceljs@3.4.0 (a downgrade) - needs investigation.
- **Expected behavior:** Upgraded dev tooling (vitest 5.x, concurrently), runtime advisory assessed and fixed or documented as not reachable.
- **Impact:** Dev-machine compromise risk via test tooling; low runtime exposure.
- **Approach:** Upgrade vitest/concurrently on a branch; check whether exceljs passes a buf to uuid v3/v5/v6 (likely unreachable); pin/override uuid if needed.
- **Acceptance criteria:**
  - npm audit shows no critical/high
  - Full suite green after upgrades
- **Tests:** Full suite + build
- **Risks / migration:** None.

### AUD-13 — Show cash and card debt separately in dashboard and report totals

**P2** · UX · Feature · Effort S · Risk Low · Phase 4 · Depends on: none

- **Why this priority:** The headline wallet total silently nets card debt, so "my money" looks smaller without saying why.
- **Evidence:**
  - packages/shared/src/engine/dashboard-overview.ts:290 totalWalletBalance = sum of active wallets (card wallets have negative balances)
  - packages/shared/src/engine/monthly-report.ts:79 availableLiquidity = wallets - debts (card debt already inside wallets)
- **Current behavior:** One number mixing cash/bank balances and card debt.
- **Expected behavior:** Cash & bank total, card debt, and the net shown separately with one-line explanations; the arithmetic is unchanged.
- **Impact:** Misread liquidity.
- **Approach:** Add two KPIs from existing wallet types; label the existing net.
- **Acceptance criteria:**
  - Cash total + card debt = existing total (reconciles)
  - Explanatory text in Arabic
- **Tests:** Engine unit test; dashboard reconciliation test
- **Risks / migration:** None.

### AUD-14 — Commit an end-to-end browser suite for the core money journeys

**P2** · Testing · Feature · Effort M · Risk Low · Phase 3 · Depends on: AUD-03

- **Why this priority:** Browser checks were run during development but live outside the repo, so they never run again.
- **Evidence:**
  - No playwright/cypress in package.json files
  - apps/web has 17 unit test files
  - Session QA scripts (gold sales, reversals) exist only in a scratch folder
- **Current behavior:** UI regressions are caught only by manual or ad-hoc runs.
- **Expected behavior:** Playwright suite against the production build + throwaway DB: sign-up, expense, transfer, card purchase + payment + reversal, association payment + reversal, gold buy/sell, report filters; phone and desktop widths, light/dark.
- **Impact:** UI regressions reach users.
- **Approach:** Port the existing scripts; run in CI (AUD-03) with a PGlite server.
- **Acceptance criteria:**
  - Suite runs in CI in < 10 min
  - Checks no horizontal overflow and no console errors per page
- **Tests:** The suite
- **Risks / migration:** None.

### AUD-15 — Verify production database connection limits and pooling

**P2** · Operations · Investigation · Effort S · Risk Low · Phase 3 · Depends on: none

- **Why this priority:** Each warm function instance opens up to 3 connections; under load many instances can exhaust a small Postgres plan. Production settings were not visible to this audit.
- **Evidence:**
  - apps/api/src/config.ts:88 DATABASE_POOL_MAX default 3
  - apps/api/src/db/client.ts openPostgres(databaseUrl, ..., poolMax)
  - Vercel creates instances per concurrency
- **Current behavior:** Unknown whether DATABASE_URL points at a pooler (PgBouncer / Neon pooled endpoint).
- **Expected behavior:** Pooled endpoint in production; documented max connections vs. expected concurrency.
- **Impact:** "too many connections" outages at peak.
- **Approach:** Check Vercel env and DB plan; switch to pooled URL if needed (transaction pooling is compatible with per-request transactions; check SET LOCAL usage).
- **Acceptance criteria:**
  - Documented connection budget
  - Load test of 50 concurrent requests without connection errors
- **Tests:** Staging load test
- **Risks / migration:** None.

### AUD-16 — Backup and restore runbook with a tested restore

**P2** · Operations · Infrastructure · Effort S · Risk Low · Phase 3 · Depends on: AUD-15

- **Why this priority:** The README asks for a manual backup before deploys; there is no schedule or tested restore.
- **Evidence:**
  - README.md:55 (manual backup advice only)
  - Local backups are manual folder copies under apps/api/data/
- **Current behavior:** Restore ability unproven.
- **Expected behavior:** Scheduled provider backups/branches, a written restore procedure, one restore drill per quarter.
- **Impact:** Data loss window unknown.
- **Approach:** Use the provider's point-in-time recovery or nightly pg_dump to storage; write the runbook.
- **Acceptance criteria:**
  - Runbook in repo
  - One successful restore into a staging database
- **Tests:** Restore drill
- **Risks / migration:** None.

### AUD-22 — Retire the hard-delete paths that bypass the new reversals

**P2** · Data Integrity · Bug · Effort S · Risk Medium · Phase 2 · Depends on: none

- **Why this priority:** Two implementations of "undo a payment" exist: the reversal keeps history, the delete paths do not.
- **Evidence:**
  - apps/api/src/routes/transfers.routes.ts:22 DELETE /api/transfers/:id deletes any transfer, including a card repayment (no credit_card_repayment_reversals row)
  - apps/api/src/routes/credit-cards.routes.ts DELETE /api/credit-cards/:id/repayments/:transferId (no longer used by the web app)
  - apps/api/src/routes/transactions.routes.ts DELETE /api/associations/:id/payments/:paymentId (no longer used by the web app)
- **Current behavior:** A card payment deleted from the transfers screen vanishes from the card's history with no reversal record.
- **Expected behavior:** Transfers into a card wallet are reversed through the card reversal (or the transfers screen sends the user there); unused delete endpoints removed or routed to reversal.
- **Impact:** Inconsistent audit trail for the same kind of record.
- **Approach:** Guard in deleteTransfer for card-destination transfers; remove or redirect the two unused endpoints after checking no client uses them.
- **Acceptance criteria:**
  - Deleting a card repayment from transfers is refused with a pointer to the card page (or creates the reversal record)
  - No route hard-deletes an association payment or card repayment
- **Tests:** API: transfers delete on card repayment; removed endpoints 404
- **Risks / migration:** None.

### AUD-17 — Measure test coverage for the shared engine and services

**P3** · Testing · Infrastructure · Effort S · Risk Low · Phase 3 · Depends on: AUD-03

- **Why this priority:** 1,635 passing tests give no view of untested branches.
- **Evidence:**
  - vitest.config.ts has no coverage configuration
- **Current behavior:** Coverage unknown.
- **Expected behavior:** Coverage report in CI; thresholds for packages/shared/src/engine.
- **Impact:** Blind spots in money logic.
- **Approach:** @vitest/coverage-v8, report only at first, then thresholds.
- **Acceptance criteria:**
  - Coverage published per CI run
- **Tests:** CI
- **Risks / migration:** None.

### AUD-18 — Stop GET requests from writing card statements

**P3** · Architecture · Refactor · Effort M · Risk Medium · Phase 3 · Depends on: AUD-01, AUD-10

- **Why this priority:** Reads have side effects (syncCard inserts charges and statements), which made AUD-01 possible and complicates caching.
- **Evidence:**
  - apps/api/src/services/credit-card.service.ts:478 load() -> syncCard() on every read, including GET /api/credit-cards
- **Current behavior:** Viewing a card closes its statements.
- **Expected behavior:** Closing runs in the daily job and after writes; reads compute without inserting.
- **Impact:** Hidden writes on reads; harder reasoning about history.
- **Approach:** Move the closing loop to the daily job and to write paths; reads use stored statements + projected open cycle.
- **Acceptance criteria:**
  - GET routes issue no INSERT/UPDATE (test with a read-only transaction)
  - Statement history identical to today for seeded scenarios
- **Tests:** card-statement-history suite; read-only transaction test
- **Risks / migration:** None.

### AUD-19 — "Installment paid" notice is never sent again after a reversal and a new payment

**P3** · Functional Gap · Bug · Effort XS · Risk Low · Phase 4 · Depends on: none

- **Why this priority:** Minor notification gap introduced by reversals.
- **Evidence:**
  - migration 0046: unique index uq_credit_card_installment_events_paid (line_id) WHERE kind = 'paid'
  - credit-card-installments.service.ts recordPaidLines() ON CONFLICT DO NOTHING
- **Current behavior:** Once a line was paid, reversed and paid again, no second "paid" event or notice.
- **Expected behavior:** A new paid event after a payment_reversed event for that line.
- **Impact:** Missing confirmation notice.
- **Approach:** Allow a paid event when the latest event for the line is payment_reversed (partial unique index change or event sequence check).
- **Acceptance criteria:**
  - Pay -> reverse -> pay produces two paid events and one new notice
- **Tests:** API test
- **Risks / migration:** Index change (additive replacement).

### AUD-20 — AI assistant: prompt-injection tests for direct execution

**P3** · Security · Investigation · Effort S · Risk Low · Phase 5 · Depends on: none

- **Why this priority:** Design is sound (pending -> confirm, row lock, expiry, single execution, tenant scope, low-risk tools only, off by default); user-entered text (descriptions, imported files) reaches the prompt and could steer a direct-execution action.
- **Evidence:**
  - packages/shared/src/ai/actions.ts:50 AI_LOW_RISK_TOOLS = record_expense, record_income, record_card_purchase
  - apps/api/src/services/ai.service.ts:457 auto = directExecution && low-risk && exact && no warnings
  - apps/api/src/services/ai.service.ts:523-535 confirmAction locks and executes once
- **Current behavior:** No test feeds injected instructions through account data.
- **Expected behavior:** Tests prove injected text in descriptions cannot trigger an action without the user's request; prompt marks data as untrusted.
- **Impact:** Low: own account only, low-risk tools, opt-in.
- **Approach:** Add adversarial fixtures to ai-actions tests with a mocked provider.
- **Acceptance criteria:**
  - Injected text never yields an executed action without an explicit user ask
- **Tests:** ai-actions.test.ts additions
- **Risks / migration:** None.

### AUD-21 — Tablet and accessibility pass (keyboard, screen reader, focus)

**P3** · UX · Investigation · Effort M · Risk Low · Phase 4 · Depends on: AUD-14

- **Why this priority:** Phone (390 px) and desktop (1366 px) were checked repeatedly; tablet widths and assistive technology were not.
- **Evidence:**
  - Browser checks in this session: 390 and 1366 widths only
  - Disabled icon buttons carry the reason in title only (e.g. reversal buttons) - not reachable by keyboard
- **Current behavior:** Unverified at 768-1024 px and with screen readers.
- **Expected behavior:** No overflow at tablet widths; every action reachable and labelled; reasons for disabled actions visible as text.
- **Impact:** Usability for some users.
- **Approach:** Automated axe checks in the E2E suite + manual keyboard pass.
- **Acceptance criteria:**
  - axe: no serious violations on core pages
  - All actions keyboard-reachable
- **Tests:** E2E with axe
- **Risks / migration:** None.


## 6. Implementation roadmap

**Phase 0 — Immediate risks:** none. No confirmed critical exposure, unauthorised financial operation or active data loss was found. Before the next production request applies 0054–0056, take a database backup/branch (manual step from AUD-04/AUD-16).

| Phase | Goals | Tasks | Depends on | Exit criteria |
|---|---|---|---|---|
| 1 — Financial correctness & safety net | Close the verified money-rule gaps; make every change verifiable | AUD-03, AUD-01, AUD-02a, AUD-02b, AUD-05 (a–d), AUD-04 | AUD-04 needs AUD-03 + AUD-16 | CI green incl. PostgreSQL job on `main`; no route accepts a future "today"; card rules enforced on all outflows; requestId on all money-creating routes; migrations run as a deploy step |
| 2 — Functional completeness & history | One overdraft rule; reversals instead of deletes; complete export | AUD-06, AUD-22, AUD-08, AUD-07 (a–d), AUD-09 | AUD-07 after AUD-06; AUD-09 after AUD-07/08 | No financial record disappears without a visible reversal; export reconciles with every module |
| 3 — Reliability, performance, operations | Scale the daily job; faster first load; tooling and runbooks | AUD-10, AUD-11, AUD-12, AUD-14, AUD-15, AUD-16, AUD-17, AUD-18 | AUD-11/21 after AUD-14; AUD-18 after AUD-01/10 | Job batches finish < 30 s at 1,000 accounts; initial JS < 200 KB gzip; npm audit clean of critical/high; tested restore |
| 4 — UX & administration | Clearer totals; accessibility; notice gaps | AUD-13, AUD-19, AUD-21 | AUD-21 after AUD-14 | Totals explained and reconciling; axe clean on core pages |
| 5 — Optional | Hardening and new features | AUD-20 + optional list below | — | As scoped |

**Major risks per phase:** P1 — tightening AUD-02/AUD-06 may refuse operations users rely on (communicate the rule; never rewrite past records). P2 — AUD-07 touches every list and report reader (follow the "reversal record table" pattern that avoided filtering 69 expense queries). P3 — AUD-18 changes when statements close (compare statement history before/after on seeded data).

### Recommended first sprint (≈ 1–1.5 weeks)

1. **AUD-03 CI** — every later fix needs an automatic, PostgreSQL-backed check; it also runs the concurrency tests for the reversals pushed this week.
2. **AUD-01 `?date=`** — smallest change (S) with the most irreversible failure mode.
3. **AUD-02a + AUD-02b card guards** — verified money-rule bypasses, one shared guard.
4. **AUD-05a/b requestId for income and association payments** — the two most frequently used money routes without duplicate protection.
5. **Manual backup/branch before the next production request** (pre-step of AUD-04/16) — migrations 0054–0056 are pending there.

## 7. Dependency map

```
AUD-03 CI ──┬─> AUD-04 deploy-step migrations <── AUD-16 backups <── AUD-15 pooling check
            ├─> AUD-05 (a–d) requestId
            ├─> AUD-10 daily job ──┐
            ├─> AUD-12 dependency upgrades
            ├─> AUD-17 coverage
            └─> AUD-14 E2E ──┬─> AUD-11 code splitting
                             └─> AUD-21 accessibility
AUD-01 ?date ──────────────────┴─> AUD-18 no writes on GET (also after AUD-10)
AUD-02a paused card ─> AUD-02b over-limit
AUD-06 overdraft rule ─> AUD-07 reversals (a–d) ─┐
AUD-08 association history ──────────────────────┴─> AUD-09 full export
Independent: AUD-13, AUD-19, AUD-20, AUD-22
```

## 8. Unresolved questions (owner decisions)

1. **Overdraft (AUD-06):** may a cash/bank wallet go negative through an expense, a loan given or a debt repayment? Today it can; transfers, gold and associations cannot.
2. **Card guards (AUD-02):** should a paused card still accept expenses entered on the expenses screen (e.g. for late-arriving bank charges)? Should "warn" over-limit show a warning on the expenses screen too?
3. **`?date=` (AUD-01):** remove it entirely (tests use an injected clock) or keep it for past dates only ("show my card as of …")?
4. **Delete vs reverse (AUD-07):** reversal for every money record, or reversal for payments only plus a visible "deleted records" history for everyday expenses/income?
5. **Associations (AUD-08):** should cancelling an association keep it in the list, and do cancelled associations count in totals?
6. **Production platform (AUD-04/15/16):** which PostgreSQL provider and plan; is point-in-time recovery available; is there a staging database?
7. **English / LTR:** is an English interface in scope? (The app is Arabic-only today; this audit treats LTR as a future feature, not a defect.)

## 9. Areas not verified

- **Production:** environment variables, Vercel settings, database provider, pooling, backups, actual data, logs, cron history. Nothing was read from production.
- **PostgreSQL behaviour:** true concurrency (separate connections) — tests exist but run only with `TEST_DATABASE_URL`; skipped here (disk 1.2 GB free).
- **Investments / stock market, savings clouds, gamification:** correctness relied on their existing test suites and integration totals, not line-by-line review.
- **Performance at scale:** no load or timing measurements (no staging environment, limited disk).
- **UI:** tablet widths, screen readers, English/LTR (not implemented). Phone (390 px) and desktop (1366 px) were checked for the features built this week.
- **AI provider behaviour:** real model responses and prompt-injection resistance (mocked provider in tests).
- **Email / push delivery** in production.
- **Runtime reachability of the `exceljs → uuid` advisory.**

## 10. Optional future features (not defects)

- English interface (LTR) and a language switch.
- Bank-statement reconciliation: import a statement and match it to wallet movements.
- Scheduled exports / encrypted backups for users.
- Card statement PDF import with charge matching.
- Budget forecasting from recurring transactions and card installments.
- Multi-currency wallets (the schema fixes EGP today).
- Shared/household accounts with per-member permissions.
- Admin: per-job duration charts and alerting on failed daily runs (job_runs already records status).

## 11. Answers to the eight questions

1. **What is wrong or risky?** One verified integrity bug that writes permanent card history from a request parameter (AUD-01); card rules bypassed through other screens (AUD-02); no CI, auto-applied production migrations without backups (AUD-03/04); missing duplicate protection on several money routes (AUD-05).
2. **What is missing?** One overdraft rule, reversals for everyday records, full export, E2E tests, coverage, operations runbooks, tablet/accessibility verification.
3. **Remove / merge / simplify?** Retire hard-delete paths that bypass reversals (AUD-22); stop writes on GET (AUD-18). No module is recommended for removal.
4. **Greatest financial or security impact?** AUD-01 (irreversible), AUD-02 (card figures wrong), AUD-05 (double counting), AUD-04 (outage / no restore).
5. **First?** CI, then AUD-01, AUD-02, AUD-05a/b, plus a production backup before migrations apply — small, verified, and they protect everything after.
6. **Exact tasks?** Section 5 (23 tasks, all fields) and `backlog.json` / `backlog.csv`.
7. **Verification?** Each task's acceptance criteria and tests; phase exit criteria in section 6.
8. **Uncertain?** Section 8 (decisions) and section 9 (not verified).

---

*Method:* static reading of routes, services, repositories, engine and migrations; `npm audit`; production build size; full test suite (131 files, 1,635 passed, 1 skipped, PGlite); one throwaway in-memory reproduction for AUD-01 (file removed afterwards). No production system, data or secret was accessed.
