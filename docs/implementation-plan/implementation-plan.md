# Implementation Plan — Audit Remediation (from the 18 October 2026 audit)

Source: [`docs/audit/2026-10-18/`](../audit/2026-10-18/audit-report.md) (unchanged). Machine-readable tasks: [`backlog.json`](backlog.json), [`backlog.csv`](backlog.csv). Checklists: [`execution-checklist.md`](execution-checklist.md).

**Status of this document:** plan only. No application code, schema, data or configuration was changed to produce it. **All estimates are preliminary** (single-developer hours, excluding review wait time and owner decisions); tasks marked *Needs Investigation* will be re-estimated when the investigation closes.

## 1. Approved business decisions and how they meet the current code

| # | Decision (as approved) | Current implementation | Conflict / ambiguity to confirm | Task |
|---|---|---|---|---|
| D1 | Wallet balances may become negative, consistently across all wallet types. | Five services refuse money leaving a wallet that lacks funds (`assertWalletCovers`: transfers with fees, gold purchases, association payments, investment funding, savings-cloud deposits); expenses, loans given, debt repayments and certificates already allow negative. 8 test assertions expect `INSUFFICIENT_FUNDS`. | **Conflicts with earlier explicit feature requirements** (gold purchases: "validate sufficient funds"; association payments: wallet must cover). "All wallet types" — card wallets are already negative by design, but their **credit limit** is a separate rule (D2). Confirm D1 overrides the gold/association specs and does not remove the card limit. | PFM-025 → PFM-024 |
| D2 | Paused cards reject new purchases; historical entry and corrections use a separate, explicitly controlled path. | Pausing a card leaves its wallet `active`; every path through `createExpense()` (expenses screen, recurring, import, AI, salary deductions) and other outflows (gold, transfers, loans, certificates, investments, clouds, association payments) can still charge it. No controlled historical path exists. | Which flows are "new purchases"? (recurring charges on a paused card, installment-plan rescheduling, imports of old statements, salary deductions). What bounds the historical path (date before pause? before open cycle?). | PFM-015 → PFM-016/017/018 |
| D3 | Reverse/void with history instead of permanent deletion, where applicable. | Association payments and card payments are reversible; expenses, income, transfers, gold, certificates, loans/debts, payouts are hard-deleted (copy only in `audit_log`). Deleting an association erases its payments **and their reversals**. Import "undo" hard-deletes a batch. | Two reversal models already exist (flag + filtered readers vs. reversal record table) — choose per type. Is **import undo** a delete (allowed, it removes a mistaken batch) or must it reverse? Are **edits** still allowed (current behaviour) or must corrections be reversal + re-entry? | PFM-026 → PFM-027..031, PFM-032 |
| D4 | Historical dates allowed for read-only queries/display; never trigger statement closure, synchronization or other state changes. | Card reads always run `syncCard()`, which writes statements — even for past dates. Salary write routes take the client date. | Meeting D4 requires reads to be side-effect free (audit AUD-18, originally P3) — **promoted into Phase 1** (PFM-012). Exact "as of" semantics for statements closed after the requested date need design. | PFM-010 → PFM-011/012/013 |

## 2. Why the phases are ordered this way

The requested phase outline was followed with two deliberate changes:

1. **CI (PFM-040/041) moved to the start of Phase 1** instead of Phase 3. It needs no production access, protects every later change, and is the only way to execute the PostgreSQL concurrency tests that the duplicate-submission and reversal work depends on. Building integrity fixes first and CI later would leave those fixes unverified on real PostgreSQL.
2. **AUD-18 (side-effect-free reads) moved from P3 into Phase 1** as PFM-012, because decision D4 cannot be satisfied while reads synchronize.
3. **Backup readiness (PFM-002) gates releases, not local work.** Most implementation can proceed locally against disposable databases; nothing is released until the gate passes.

| Phase | Goal | Tasks | Prelim. hours |
|---|---|---|---|
| 0 | Safety and readiness | PFM-001, PFM-002, PFM-003, PFM-004, PFM-005 | 8 h |
| 1 | CI baseline and high-risk integrity | PFM-040, PFM-041, PFM-010, PFM-011, PFM-012, PFM-013, PFM-014, PFM-015, PFM-016, PFM-017, PFM-018 | 62 h |
| 2 | Transaction integrity and business rules | PFM-020, PFM-021, PFM-022, PFM-023, PFM-024, PFM-025, PFM-026, PFM-027, PFM-028, PFM-029, PFM-030, PFM-031, PFM-032, PFM-033 | 98 h |
| 3 | Testing and delivery safety | PFM-042, PFM-043, PFM-044, PFM-045, PFM-046, PFM-047 | 44 h |
| 4 | Reporting, performance, maintenance | PFM-050, PFM-051, PFM-052, PFM-053, PFM-054, PFM-055, PFM-056, PFM-057, PFM-058, PFM-059 | 56 h |
| **Total** | | 46 tasks | **268 h** |

## 3. Status meanings

- **Ready** — can start now, locally, with no owner decision or production access. Internal ordering is in "Depends on".
- **Needs Investigation** — scope/root cause not confirmed; output is a decision or table, then the follow-up task is re-estimated.
- **Blocked** — waits for an owner decision, owner access to production, or a Blocked/Investigation prerequisite (named in "Blocked by").
- Flags: **Needs production access** (owner-run, read-only), **Release requires safety gate** (may be built locally, never released before PFM-002/003 pass and the owner approves), **Disposable test DB**.

## 4. Dependency graph

```
SAFETY GATE (owner)                  PFM-001 provider ──┬─> PFM-002 backup verified ──┬─> PFM-014 early-closed statements check (restored copy)
                                                        │                             ├─> PFM-047 backup runbook + drill
                                                        ├─> PFM-003 migration status ─┴─> PFM-046 deploy-step migrations (also needs PFM-040, PFM-047)
                                                        └─> PFM-053 pooling check
LOCAL SAFETY NET                     PFM-004 test-DB guard ─┐
                                     PFM-040 CI ────────────┴─> PFM-041 CI PostgreSQL ─┬─> PFM-020..023 requestId (concurrency proof)
                                                                                       ├─> PFM-027..030 reversals
                                                                                       └─> PFM-052 daily-job batching
                                     PFM-040 ─> PFM-042 reconciliation ─> PFM-043 lifecycle
                                     PFM-040 ─> PFM-044 E2E ─┬─> PFM-054 code splitting
                                                             └─> PFM-058 accessibility pass
                                     PFM-040 ─> PFM-045 coverage, PFM-055 dev-tool upgrades
DATES (D4)                           PFM-010 inventory ─> PFM-011 server clock ─┬─> PFM-012 side-effect-free card reads
                                                                                └─> PFM-013 salary planner
CARDS (D2)                           PFM-015 classification (owner) ─┬─> PFM-016 paused guard ─> PFM-017 over-limit
                                                                     └─> PFM-018 historical path
OVERDRAFT (D1)                       PFM-025 conflicts (owner) ─> PFM-024 remove funds-only refusals
REVERSALS (D3)                       PFM-026 design (owner) ─> PFM-027 expenses/income, PFM-028 transfers ─> PFM-031 retire deletes
                                                              PFM-029 gold, PFM-030 certificates/loans/payouts
                                     PFM-027..030 + PFM-032 ─> PFM-050 full export
INDEPENDENT                          PFM-005, PFM-032, PFM-033, PFM-051, PFM-056, PFM-057, PFM-059
```

## 5. Recommended execution order

1. **Owner, in parallel with everything below:** PFM-001 → PFM-002 → PFM-003 (gate), then PFM-014, PFM-047, PFM-053. Decisions: PFM-015, PFM-025, PFM-026 (and the questions in section 1).
2. **Local safety net:** PFM-004 → PFM-040 → PFM-041; PFM-005.
3. **Dates (highest verified risk):** PFM-010 → PFM-011 → PFM-012 → PFM-013.
4. **Duplicate submission:** PFM-020, PFM-021 (most used), then PFM-022, PFM-023.
5. **Cards:** after PFM-015 approval → PFM-016 → PFM-017; PFM-018.
6. **Test depth:** PFM-042 → PFM-043; PFM-044.
7. **Overdraft:** after PFM-025 → PFM-024 (run PFM-042 before and after).
8. **Reversals:** after PFM-026 → PFM-028 (fixes AUD-22 first) → PFM-031; PFM-027; PFM-029; PFM-030; PFM-032; PFM-033.
9. **Delivery:** PFM-046 (needs the gate) before the first release containing migrations.
10. **Phase 4:** PFM-051 → PFM-052; PFM-050; PFM-054; PFM-055/056; PFM-057; PFM-058; PFM-059.

## 6. Release grouping (each release needs the safety gate + owner approval)

| Release | Contents | Schema change | Notes |
|---|---|---|---|
| R0 (no deploy) | PFM-004, PFM-005, PFM-040, PFM-041, PFM-042, PFM-043, PFM-044, PFM-045, PFM-055 | none | Tooling/tests only; merge freely once reviewed. |
| R1 — date integrity | PFM-011, PFM-012, PFM-013 | none | Ship together: the clock change and side-effect-free reads must arrive at once. Run PFM-014 on the restored copy first. |
| R2 — duplicate submission | PFM-020..023 | additive (request_id + partial unique indexes) | Needs PFM-046 or a manual, backed-up migration. |
| R3 — card rules | PFM-016, PFM-017, PFM-018 | possibly additive (entry-kind tag) | Communicate the new refusals to the owner before release. |
| R4 — overdraft | PFM-024 | none | Ship with the reconciliation harness green. |
| R5 — reversals | PFM-028 + PFM-031 first; then PFM-027, PFM-029, PFM-030, PFM-032, PFM-033 | additive per type | One record type per release keeps rollback simple. |
| R6 — reporting/performance | PFM-050, PFM-052, PFM-054, PFM-057 | additive (job cursor) | |
| Ops | PFM-046, PFM-047 | none | Process changes; owner-approved. |

## 7. Major risks

- **Financial semantics changes (PFM-016/017/024):** users will see new refusals (cards) or loss of refusals (funds). Mitigation: owner sign-off on PFM-015/025, release notes, reconciliation harness before/after.
- **Reversals touch every reader (PFM-027..030):** a missed reader double-counts. Mitigation: PFM-026 reader inventory, PFM-042 invariants, prefer the reversal-record-table model where readers are many.
- **Date refactor (PFM-011/012):** statement closing behaviour must stay identical. Mitigation: compare statement history for seeded scenarios before/after; boundary tests (closing day, month end, 31st, Cairo midnight).
- **Production state unknown (PFM-002/003):** migrations 0054–0056 may already be applied. Mitigation: no release until known.
- **Test-database destruction (PFM-004):** must land before any PostgreSQL test run.

## 8. Audit finding coverage

| Audit task | Title | Covered by |
|---|---|---|
| AUD-01 | Stop client-supplied "today" (?date=) from closing card statements early | PFM-010, PFM-011, PFM-012, PFM-013, PFM-014 |
| AUD-02a | A paused (disabled) card must refuse new spending from every screen | PFM-016, PFM-018 |
| AUD-02b | Apply the card's over-limit policy to every outflow on a card wallet | PFM-017 |
| AUD-03 | Continuous integration: typecheck, lint, tests and a PostgreSQL run on every push | PFM-040, PFM-041, PFM-042, PFM-043 |
| AUD-04 | Run production migrations as an explicit, backed-up deploy step (not on first request) | PFM-001, PFM-002, PFM-003, PFM-005, PFM-046 |
| AUD-05 | Duplicate-submission protection (requestId) for the money operations that lack it | PFM-020, PFM-021, PFM-022, PFM-023 |
| AUD-06 | Decide one overdraft rule for money leaving a wallet | PFM-024, PFM-025 |
| AUD-07 | Reverse (keep history) instead of hard-deleting everyday money records | PFM-026, PFM-027, PFM-028, PFM-029, PFM-030 |
| AUD-08 | Deleting an association erases its payment and reversal history | PFM-032 |
| AUD-09 | Complete the data export (associations, cards, loans/debts, investments, clouds, reversals) | PFM-050 |
| AUD-10 | Make the daily job scale beyond a handful of accounts | PFM-051, PFM-052 |
| AUD-11 | Split the web bundle by route | PFM-054 |
| AUD-12 | Resolve dependency advisories (dev tooling critical, runtime exceljs/uuid moderate) | PFM-055, PFM-056 |
| AUD-13 | Show cash and card debt separately in dashboard and report totals | PFM-057 |
| AUD-14 | Commit an end-to-end browser suite for the core money journeys | PFM-042, PFM-044 |
| AUD-15 | Verify production database connection limits and pooling | PFM-001, PFM-053 |
| AUD-16 | Backup and restore runbook with a tested restore | PFM-001, PFM-002, PFM-005, PFM-047 |
| AUD-22 | Retire the hard-delete paths that bypass the new reversals | PFM-028, PFM-031 |
| AUD-17 | Measure test coverage for the shared engine and services | PFM-045 |
| AUD-18 | Stop GET requests from writing card statements | PFM-012 |
| AUD-19 | "Installment paid" notice is never sent again after a reversal and a new payment | PFM-033 |
| AUD-20 | AI assistant: prompt-injection tests for direct execution | PFM-059 |
| AUD-21 | Tablet and accessibility pass (keyboard, screen reader, focus) | PFM-058 |

New findings recorded during preflight/planning: **NEW-F23** salary routes accept a client "today" (PFM-010, PFM-013); **NEW-F24** test helper drops the schema of whatever `TEST_DATABASE_URL` points to (PFM-004); **DECISION-1/3** conflicts (PFM-025, PFM-026).

## 9. Task details

## Phase 0 — Safety and readiness

### PFM-001 — Identify the production database provider, project and access path

**Critical** · Investigation · **Blocked** · Risk Low · ~1 h (preliminary) · Depends on: none · Blocked by: Owner access to Vercel / database provider · Needs production access (owner) · Audit: AUD-04, AUD-15, AUD-16

- **Problem:** Nothing in the repository states which PostgreSQL provider and project back production. Local evidence only suggests Vercel + Neon (`.vercel/project.json` exists; Neon agent skills are installed). Without this, no backup or migration status can be verified.
- **Impact:** Every production-affecting task is blocked until the provider and a safe, read-only access path are known.
- **Affected:** `.vercel/project.json (non-secret ids)`; `Vercel project environment (owner access)`; `README.md deployment section`
- **Evidence:** Preflight 2026-10-18: no DATABASE_URL on this machine; .env.local holds a Vercel token only; no backup records in the repository
- **Solution:** Owner confirms provider, project/branch name, plan (history retention / point-in-time recovery) and who can access it. Record only non-secret facts.
- **Steps:**
  1. Owner opens the Vercel project settings and names the database integration
  2. Owner records provider, project name, production branch name, retention window in docs/implementation-plan/decision-log (no URLs/credentials)
  3. Decide the read-only access method for PFM-002/003 (owner-run queries, or a read-only role used by the owner)
- **Effort assumptions:** Owner has dashboard access; no provider migration needed.
- **Acceptance criteria:**
  - Provider, project, production branch and retention window recorded without secrets
  - A named person and method for read-only checks is agreed
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner confirms the recorded facts match the provider console
- **Migration:** None
- **Production impact:** Read-only (console inspection).
- **Rollback / recovery:** Not applicable (no change).
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-002 — Verify a recent, restorable production backup (safety gate)

**Critical** · Verification · **Blocked** · Risk Medium · ~3 h (preliminary) · Depends on: PFM-001 · Blocked by: PFM-001; owner action/authorisation · Needs production access (owner) · Audit: AUD-04, AUD-16

- **Problem:** Production backup readiness is unverified. Local PGlite copies under apps/api/data/ are not production backups. Migrations 0054-0056 were pushed to main and may already be applied.
- **Impact:** Without a verified restore point, any production-affecting release risks unrecoverable financial data loss.
- **Affected:** `Database provider console`; `docs/implementation-plan/execution-checklist.md`
- **Evidence:** Preflight report 2026-10-18 (gate 0.2 failed); README.md:55 recommends a manual backup but no record exists
- **Solution:** Owner creates (or identifies) a backup/branch/snapshot taken after the last production financial writes, and proves it restores by restoring it into a disposable branch and running read-only row counts.
- **Steps:**
  1. Owner creates a named snapshot/branch (or pg_dump) of production and notes its timestamp
  2. Owner restores it into a disposable branch/database (never over production)
  3. Run read-only counts on the restored copy (users, wallets, expense_transactions, schema_migrations) and compare with production counts taken at the same time
  4. Record backup name, timestamp, restore test result in the decision log (no URLs/credentials)
  5. Delete nothing; keep the disposable restore until the next release is verified
- **Effort assumptions:** Provider supports branches/snapshots or the owner can run pg_dump; database small enough to restore within an hour.
- **Acceptance criteria:**
  - A backup newer than the last production write before the planned release exists, with timestamp recorded
  - A restore into a disposable target succeeded and counts match
  - Gate recorded as PASSED with date in the decision log
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner signs off the restore result
- **Migration:** None
- **Production impact:** Reads production (backup creation is provider-side). No writes to production data.
- **Rollback / recovery:** Not applicable; the disposable restore target can be removed later by the owner.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-003 — Determine production migration status read-only (0054-0056)

**High** · Investigation · **Blocked** · Risk Low · ~1 h (preliminary) · Depends on: PFM-001 · Blocked by: PFM-001; owner access · Needs production access (owner) · Audit: AUD-04

- **Problem:** Production auto-applies migrations on the first request after deploy; whether 0054_gold_sales, 0055_association_payment_reversals and 0056_credit_card_repayment_reversals already ran is unknown.
- **Impact:** Release planning (and rollback strategy) differs depending on which migrations are applied.
- **Affected:** `schema_migrations table (production, read-only)`; `Vercel deployment history`
- **Evidence:** apps/api/src/bootstrap.ts:35 runMigrations on start; git log: ed5f97e (0054), 3a57772 (0055), 934a4bc (0056) pushed to main
- **Solution:** Owner runs `SELECT id, applied_at FROM schema_migrations ORDER BY id DESC LIMIT 5` on production through a read-only session (or on the PFM-002 restored copy) and checks which commit is deployed.
- **Steps:**
  1. Check the deployed commit in Vercel
  2. Run the read-only query (or inspect the restored copy from PFM-002)
  3. Record ids and applied_at in the decision log
- **Effort assumptions:** Read-only access available via PFM-001.
- **Acceptance criteria:**
  - Applied migration ids and deployed commit recorded
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner confirms
- **Migration:** None
- **Production impact:** Read-only query.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-004 — Make the test-database helper refuse non-disposable databases

**High** · Implementation · **Ready** · Risk Low · ~2 h (preliminary) · Depends on: none · Audit: NEW-F24

- **Problem:** When TEST_DATABASE_URL is set, apps/api/test/helpers.ts openTestDatabase() runs `DROP SCHEMA public CASCADE` on that database with no check of what it points to. A mis-set variable (e.g. copied from production) would wipe it.
- **Impact:** Catastrophic data loss if a test run is ever pointed at a real database; PostgreSQL CI (PFM-041) will start using this variable.
- **Affected:** `apps/api/test/helpers.ts openTestDatabase()`
- **Evidence:** apps/api/test/helpers.ts:57-62 (DROP SCHEMA public CASCADE when TEST_DATABASE_URL is set); Preflight confirmed the variable is unset on this machine today
- **Solution:** Refuse to run unless the target is clearly disposable: host is localhost/127.0.0.1/a CI service name AND the database name ends in `_test`, or an explicit TEST_DATABASE_DISPOSABLE=yes plus name check. Never print the URL.
- **Steps:**
  1. Parse the URL (without logging it); check host and database name
  2. Throw a clear error otherwise
  3. Document the rule in README testing section
- **Effort assumptions:** No change to tests themselves.
- **Acceptance criteria:**
  - A TEST_DATABASE_URL with a non-test database name or non-local host makes the suite fail before any SQL runs
  - A local `pfm_test` database still works
- **Automated tests:** Unit test of the guard with sample URLs (no connection)
- **Manual verification:** Run one API test file with a local disposable Postgres (when disk allows)
- **Migration:** None
- **Production impact:** None (test tooling only).
- **Rollback / recovery:** Revert the commit.
- **Deployment:** Merge only; not deployed.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched; Guard error message names the rule, not the URL

### PFM-005 — Adopt the safety gate and preflight checklist for every financial change

**High** · Documentation · **Ready** · Risk Low · ~1 h (preliminary) · Depends on: none · Audit: AUD-04, AUD-16

- **Problem:** Preflight steps were reconstructed per task; there is no standing checklist or pull-request template enforcing them.
- **Impact:** Inconsistent preflight before financial changes.
- **Affected:** `docs/implementation-plan/execution-checklist.md`; `.github/pull_request_template.md (new, with PFM-040)`
- **Evidence:** This planning package (execution-checklist.md)
- **Solution:** Use execution-checklist.md as the source; add a PR template linking it once CI exists.
- **Steps:**
  1. Review execution-checklist.md with the owner
  2. Add .github/pull_request_template.md with the gate checkboxes (with PFM-040)
- **Effort assumptions:** Checklist already drafted in this package.
- **Acceptance criteria:**
  - Owner approves the checklist
  - PR template references it
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner review
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)


## Phase 1 — CI baseline and high-risk financial integrity

### PFM-040 — CI workflow: typecheck, lint, tests (PGlite) and production build on every push and PR

**High** · Implementation · **Ready** · Risk Low · ~4 h (preliminary) · Depends on: none · Audit: AUD-03

- **Problem:** No CI exists; every check runs only on one developer machine and main is pushed directly.
- **Impact:** Regressions in money paths can be pushed unseen.
- **Affected:** `.github/workflows/ci.yml (new)`; `package.json scripts verify/build:vercel`
- **Evidence:** No .github/workflows directory; Local suite 2026-10-18: 131 files, 1,635 passed, 1 skipped
- **Solution:** GitHub Actions on push/PR: Node 22, npm ci, npm run typecheck, npm run lint, npm test, npm run build:vercel. Uses in-memory PGlite only (no secrets).
- **Steps:**
  1. Add workflow with caching
  2. Ensure no production secrets are referenced
  3. Owner enables branch protection on main requiring the check
- **Effort assumptions:** GitHub-hosted runners; suite fits in the free tier time.
- **Acceptance criteria:**
  - Workflow runs on push and PR
  - A failing test makes the run fail
  - No secrets referenced in the workflow
- **Automated tests:** The workflow itself (deliberately failing commit on a throwaway branch)
- **Manual verification:** Owner enables branch protection
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Disable or revert the workflow.
- **Deployment:** Merge only.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-041 — CI PostgreSQL job running the concurrency and integration tests on a disposable service database

**High** · Implementation · **Ready** · Risk Low · ~4 h (preliminary) · Depends on: PFM-004, PFM-040 · Disposable test DB · Audit: AUD-03

- **Problem:** Tests gated by `it.runIf(!!process.env.TEST_DATABASE_URL)` (true concurrency on separate connections) have never run.
- **Impact:** Race conditions in payments/reversals are untested on real PostgreSQL.
- **Affected:** `.github/workflows/ci.yml`; `apps/api/test/*.test.ts (runIf TEST_DATABASE_URL)`
- **Evidence:** apps/api/test/association-partial-payments.test.ts:159; PGlite has a single connection (comment in the same file)
- **Solution:** Second CI job with a postgres:17 service container, TEST_DATABASE_URL pointing at a `pfm_test` database on localhost (passes PFM-004 guard).
- **Steps:**
  1. Add the job and service container
  2. Run the API project with TEST_DATABASE_URL
  3. Fail on any skipped runIf test in this job (assert skip count = 0)
- **Effort assumptions:** Suite runtime on Postgres similar to PGlite.
- **Acceptance criteria:**
  - Job runs the previously skipped tests and they pass
  - Skip count in this job is 0
- **Automated tests:** Existing runIf(TEST_DATABASE_URL) tests
- **Manual verification:** Read the job log once to confirm the tests executed
- **Migration:** None
- **Production impact:** None (disposable CI database).
- **Rollback / recovery:** Revert the job.
- **Deployment:** Merge only.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-010 — Inventory every client-supplied date that reaches a write path

**High** · Investigation · **Needs Investigation** · Risk Low · ~3 h (preliminary) · Depends on: none · Audit: AUD-01, NEW-F23

- **Problem:** AUD-01 covered credit-card routes; preflight found the salary routes also pass a client `?date=` as "today" into allCardDues() -> load() -> syncCard(), and into salary write services. Other routes may do the same.
- **Impact:** Unknown number of paths where a client date can change financial state.
- **Affected:** `apps/api/src/routes/credit-cards.routes.ts:35`; `apps/api/src/routes/salary.routes.ts:22,32,63,74,77,81`; `apps/api/src/services/salary.service.ts (paymentOf, planBetween, payDeduction, adjustPayment, receiveSalary, unlinkReceipt)`; `all routes with a `date` query schema`
- **Evidence:** credit-cards.routes.ts:35 todayOf(); salary.routes.ts:32 todayOf() used by 4 write routes; salary.service.ts:457 allCardDues(q, today); credit-card.service.ts:552-555 allCardDues -> load -> syncCard
- **Solution:** Grep every query schema with a date-like field and trace whether it reaches INSERT/UPDATE/DELETE or a function that does; classify each as "display filter" or "mutation input".
- **Steps:**
  1. List all query schemas with date/asOf/today fields
  2. Trace each to services; mark writes
  3. Record a table: route, parameter, reaches writes (yes/no), intended meaning
  4. Update PFM-011..014 scope
- **Effort assumptions:** Static tracing only.
- **Acceptance criteria:**
  - Table of every date query parameter with its write reachability
  - Each write-reaching parameter has an owning task
- **Automated tests:** none (non-code task)
- **Manual verification:** Peer review of the table
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-011 — Server-authoritative clock: injectable clock for tests, no client "today" in production

**High** · Implementation · **Ready** · Risk Medium · ~8 h (preliminary) · Depends on: PFM-010 · Release requires safety gate · Audit: AUD-01

- **Problem:** Tests rely on `?date=` to simulate time, which is why the parameter exists in production.
- **Impact:** Removing the parameter without a replacement would break hundreds of card/salary tests.
- **Affected:** `apps/api/src/app.ts buildApp options`; `apps/api/src/routes/credit-cards.routes.ts`; `apps/api/src/routes/salary.routes.ts`; `apps/api/test/helpers.ts`; `card/salary test files`
- **Evidence:** credit-cards.routes.ts:35, salary.routes.ts:32; tests call ?date= extensively (e.g. credit-card-installments.test.ts)
- **Solution:** Add a `clock` option to buildApp (default: Africa/Cairo today()); routes use clock.today() for state; tests set the clock instead of ?date. The query parameter is kept only as an explicit read-only `asOf` (PFM-012).
- **Steps:**
  1. Add clock to BuildAppOptions and createTestContext
  2. Replace todayOf() for state with clock.today()
  3. Migrate tests from ?date= to the injected clock (mechanical)
  4. Keep timezone handling (configureTimeZone) unchanged
- **Effort assumptions:** Mostly mechanical test changes; ~10 test files touched.
- **Acceptance criteria:**
  - No production code path takes "today" from the request
  - All card and salary suites pass with the injected clock
  - Statement-boundary tests (closing day 20, month ends, 31st) unchanged in outcome
- **Automated tests:** Existing credit-cards, card-statement-history, credit-card-installments, salary suites; New: request with ?date in the future changes nothing on write routes
- **Manual verification:** Card page and salary planner behave identically in the browser
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert the commit (no schema or data change).
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-012 — Card reads become side-effect free; historical "as of" view is display-only

**High** · Implementation · **Ready** · Risk High · ~12 h (preliminary) · Depends on: PFM-011 · Release requires safety gate · Audit: AUD-01, AUD-18

- **Problem:** Every card read calls load() -> syncCard(), which inserts statements and assigns charges/lines. Approved decision 4 forbids historical dates from triggering synchronization; today even a past-date read writes.
- **Impact:** Reads can create permanent ledger state; historical views cannot be offered safely.
- **Affected:** `apps/api/src/services/credit-card.service.ts syncCard() (221-300), load() (478), getOverview, getCard, allCardDues`; `credit-card-installments.service.ts statesFor()`
- **Evidence:** credit-card.service.ts:478 load() = compute(await syncCard(...)); Audit probe: GET ?date=2030-01-01 closed the 2026-10-20 cycle and locked a purchase
- **Solution:** Split syncCard into (a) a write step that runs only with the server clock (on write routes, daily job, and once per read with the server date if still needed) and (b) a pure compute step that projects state as of a requested past date from stored rows without writing. A requested asOf later than server today is rejected (400).
- **Steps:**
  1. Introduce syncCardAt(serverToday) used by writes and the daily job
  2. Make compute accept asOf <= serverToday and treat statements with period_end >= asOf as not yet closed (display only)
  3. GET routes: run sync with server date (or not at all, decided in PFM-010), then compute asOf
  4. Validate asOf at the boundary (isoDate, <= today, >= card opening date)
  5. Read-only transaction test proving GET with asOf issues no writes
- **Effort assumptions:** Statement projection logic reuses statementCycleFor; preliminary — may grow if the as-of semantics for installment lines need design.
- **Acceptance criteria:**
  - GET with any asOf issues no INSERT/UPDATE/DELETE (verified in a read-only transaction)
  - A future asOf returns 400 with a clear Arabic message
  - Statement history for seeded scenarios identical before/after the change
  - Normal closing still happens with the server clock
- **Automated tests:** Crafted early-close request: statements unchanged; Future date on mutation endpoints refused/ignored; Historical asOf read returns expected figures; Normal close + edit/lock behaviour; Closing-day/month-end/timezone boundaries (Africa/Cairo midnight); Another user's card id with asOf -> 404
- **Manual verification:** Card page, statements and installment plan pages unchanged for current date
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert the commit; no schema change. Statements created meanwhile by the server clock are valid.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-013 — Salary planner: separate the as-of query from salary write operations

**High** · Implementation · **Needs Investigation** · Risk Medium · ~5 h (preliminary) · Depends on: PFM-010, PFM-011 · Release requires safety gate · Audit: AUD-01, NEW-F23

- **Problem:** salary.routes.ts passes the client date to payDeduction, adjustPayment, receiveSalary and unlinkReceipt, and the planner's card dues call syncCard.
- **Impact:** A client date can influence salary write decisions and close card statements.
- **Affected:** `apps/api/src/routes/salary.routes.ts`; `apps/api/src/services/salary.service.ts`
- **Evidence:** salary.routes.ts:63,74,77,81 pass todayOf(req); salary.service.ts:457 allCardDues(q, today)
- **Solution:** Writes use the server clock; the planner view accepts a validated asOf for display only and uses PFM-012's side-effect-free card projection.
- **Steps:**
  1. Confirm from PFM-010 what each salary write uses "today" for
  2. Switch writes to the server clock
  3. Keep a validated display asOf
  4. Tests
- **Effort assumptions:** Preliminary until PFM-010 confirms the uses.
- **Acceptance criteria:**
  - Salary writes ignore/refuse client dates
  - Planner view with past asOf writes nothing
- **Automated tests:** Salary suite with injected clock; Read-only transaction test for the planner view
- **Manual verification:** Salary planner page
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert the commit.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-014 — Read-only check for statements closed before their period ended

**High** · Verification · **Blocked** · Risk Low · ~1 h (preliminary) · Depends on: PFM-002 · Blocked by: PFM-002 (restored copy) · Needs production access (owner) · Audit: AUD-01

- **Problem:** Unknown whether any production or local statement was closed early through ?date.
- **Impact:** If any exist, purchases are wrongly locked; repair must be designed separately.
- **Affected:** `credit_card_statements (read-only query)`
- **Evidence:** credit_card_statements has period_end and created_at (migration 0034)
- **Solution:** Query statements where created_at::date <= period_end (closed on or before their own last day). Run on the PFM-002 restored copy, not on production.
- **Steps:**
  1. Run the query on the restored copy and on the local database
  2. Record counts only (no personal data) in the decision log
  3. If any found: open a separate, owner-approved repair task
- **Effort assumptions:** Query only.
- **Acceptance criteria:**
  - Count recorded for production copy and local DB
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner reviews counts
- **Migration:** None
- **Production impact:** None (runs on a restored copy).
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-015 — Classify every path that adds spending to a card wallet (new vs historical vs correction vs reversal)

**High** · Investigation · **Needs Investigation** · Risk Low · ~4 h (preliminary) · Depends on: none · Audit: AUD-02

- **Problem:** Card rules (paused, over limit) are enforced only on card-page purchases, but createExpense() is called by recurring transactions, imports, the AI assistant, salary deductions, installment-plan creation/rescheduling, and other modules can take money out of a card wallet (gold, transfers, loans, certificates, investments, clouds, association payments).
- **Impact:** Without a classification, a central guard would either block legitimate history/corrections or leave gaps.
- **Affected:** `expense.service.ts createExpense/updateExpense`; `recurring.service.ts:378`; `import-export/commit.ts:96`; `ai/actions.ts:335`; `salary.service.ts:772`; `credit-card-installments.service.ts:185,497,500`; `credit-card.service.ts:773`; `gold.service.ts`; `transfer.service.ts`; `settlement.service.ts`; `certificates.service.ts`; `investments.service.ts`; `investment-clouds.service.ts`; `associations.service.ts`
- **Evidence:** grep createExpense call sites (preflight); credit-card.service.ts:729-730 paused card keeps wallet active; credit-card.service.ts:768-770 limit check only in addPurchase
- **Solution:** Produce a table: entry point -> category (new activity / historical record / correction (edit) / reversal / plan cost) -> rule (block when paused? check limit?). Owner approves the table.
- **Steps:**
  1. List entry points
  2. Propose a category and rule for each
  3. Identify the controlled historical path (see PFM-018)
  4. Owner sign-off
- **Effort assumptions:** Static analysis.
- **Acceptance criteria:**
  - Every card-wallet outflow path classified with an approved rule
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner approval
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-016 — Central card-spending guard: paused cards reject new activity from every entry point

**High** · Implementation · **Blocked** · Risk Medium · ~8 h (preliminary) · Depends on: PFM-015 · Blocked by: PFM-015 approval · Release requires safety gate · Audit: AUD-02a

- **Problem:** A paused card's wallet stays active, so new spending through other screens is accepted.
- **Impact:** Card figures include spending the card is set to refuse (approved decision 2).
- **Affected:** `new services/card-spending-guard.ts (one place)`; `every entry point classified "new activity" in PFM-015`
- **Evidence:** credit-card.service.ts:729-730; guards.ts:27-50 requireWallet checks only wallet status/date
- **Solution:** assertCardAcceptsSpending(q, walletId, amount, kind) called by every new-activity path; repayments and reversals unaffected; historical path handled by PFM-018.
- **Steps:**
  1. Implement the guard with cardOfWallet()
  2. Call it from each new-activity entry point (per PFM-015)
  3. Arabic message naming the card and its status
  4. Tests per entry point
- **Effort assumptions:** About 10 entry points; preliminary until PFM-015 is approved.
- **Acceptance criteria:**
  - Each new-activity entry point on a paused card returns 422 with the card message
  - Repayments, reversals and edits of existing records keep working
  - Re-activated card accepts spending
- **Automated tests:** API test per entry point (expense, recurring run, import, AI action, gold, transfer out, loan given, certificate, investment funding, cloud deposit, association payment, installment plan); Cross-user card id -> 404
- **Manual verification:** Expenses screen with a paused card shows the message
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert the commit (no data change).
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-017 — Apply the over-limit policy (block / warn) in the same guard

**High** · Implementation · **Blocked** · Risk Medium · ~5 h (preliminary) · Depends on: PFM-016 · Blocked by: PFM-016 (which waits for PFM-015 approval) · Release requires safety gate · Audit: AUD-02b

- **Problem:** over_limit_policy = block is enforced only in addPurchase; other paths ignore the limit.
- **Impact:** Available credit can go negative without the configured block or warning.
- **Affected:** `card-spending-guard.ts`; `credit-card.service.ts cardFigures usage`
- **Evidence:** credit-card.service.ts:768-770; wallet.service.ts:66-75 card wallets skipped by assertWalletCovers
- **Solution:** Guard computes limitUsed + amount with the existing cardFigures (no second formula); block -> 422 with available amount; warn -> allowed + overLimit flag in the response.
- **Steps:**
  1. Extend guard
  2. Return warning flag through each entry point response where the UI can show it
  3. Tests
- **Effort assumptions:** UI warning display may need small changes per screen.
- **Acceptance criteria:**
  - Over-limit on block card refused everywhere with the available amount
  - warn card saved with a visible warning
  - Same figures as the card page
- **Automated tests:** block/warn per entry point; Engine cardFigures unchanged (existing tests)
- **Manual verification:** Warning visible on expenses screen
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert the commit.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-018 — Controlled historical-entry path for card wallets

**Medium** · Implementation · **Needs Investigation** · Risk Medium · ~8 h (preliminary) · Depends on: PFM-015 · Release requires safety gate · Audit: AUD-02a

- **Problem:** Approved decision 2 requires historical transactions and corrections to use a separate, explicitly controlled path, which does not exist (imports bypass with `history: true` only for gold).
- **Impact:** Without it, PFM-016 would block legitimate late-arriving or historical card records.
- **Affected:** `expense creation API (new explicit flag or endpoint)`; `import-export/commit.ts`; `web expense form (advanced option)`
- **Evidence:** import-export/commit.ts uses createPurchase(..., { history: true }) for gold only
- **Solution:** Option to decide: an explicit `recordType: "historical"` flag allowed only for dates before the card was paused (or before the open cycle), audited (tagged on the record), and still validated for amount/category/wallet ownership; never usable to create a dated-today purchase.
- **Steps:**
  1. Owner chooses the exact rule (date bound, who can use it, UI placement)
  2. Implement flag + audit tag
  3. Imports use it explicitly
  4. Tests
- **Effort assumptions:** Preliminary; depends on the chosen rule.
- **Acceptance criteria:**
  - Historical entry on a paused card succeeds only within the approved bound and is tagged
  - Same request without the flag is refused
  - Cannot bypass amount/ownership validation
- **Automated tests:** Flag within/outside bound; Cross-user; Import of historical card rows
- **Manual verification:** Owner tries the UI flow
- **Migration:** Possibly an additive tag column on expense_transactions (e.g. entry_kind).
- **Production impact:** Additive column when released.
- **Rollback / recovery:** Revert code; additive column can stay unused.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched


## Phase 2 — Transaction integrity and business rules

### PFM-020 — Duplicate-submission protection (requestId) for income records

**High** · Implementation · **Ready** · Risk Low · ~5 h (preliminary) · Depends on: PFM-041 · Release requires safety gate · Audit: AUD-05, AUD-05a

- **Problem:** Income records have no idempotency key; a retry, second tab or network failure can save the same money twice.
- **Impact:** Double-counted money in balances, reports and progress figures.
- **Affected:** `packages/shared/src/validation/schemas.ts incomeCreateSchema (:223)`; `apps/api/src/services/income.service.ts`; `apps/web income form`
- **Evidence:** schemas.ts:223 no requestId
- **Solution:** Same pattern as gold/expenses: optional `requestId` (UUID) in the create schema; `request_id UUID` column with unique partial index (user_id, request_id); look up first and return the existing record; ON CONFLICT DO NOTHING for races; forms send newRequestId() per opened form.
- **Steps:**
  1. Additive migration (column + partial unique index)
  2. Schema + service lookup-first + conflict handling
  3. Reuse across types -> 409
  4. Web forms send requestId
  5. Tests incl. PostgreSQL concurrency in CI
- **Effort assumptions:** Pattern already exists (gold_transactions, expense_transactions).
- **Acceptance criteria:**
  - Same requestId twice -> one record, one wallet movement, identical response
  - Two different requestIds with identical amount/date -> two records (legitimate)
  - Concurrent duplicates (PostgreSQL job) -> one record
  - A failed attempt can be retried with the same id
  - Another user's requestId never returns my record
- **Automated tests:** Retry; Concurrent retry (TEST_DATABASE_URL); Legitimate repeat with new id; Failure then retry; Isolation; Migration test: existing rows unchanged
- **Manual verification:** Double-click on the form saves once
- **Migration:** Additive: request_id UUID column + partial unique index; no data change.
- **Production impact:** Additive schema change on release.
- **Rollback / recovery:** Revert code; column/index are additive and can remain.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-021 — Duplicate-submission protection (requestId) for association installment payments

**High** · Implementation · **Ready** · Risk Low · ~5 h (preliminary) · Depends on: PFM-041 · Release requires safety gate · Audit: AUD-05, AUD-05b

- **Problem:** Association installment payments have no idempotency key; a retry, second tab or network failure can save the same money twice.
- **Impact:** Double-counted money in balances, reports and progress figures.
- **Affected:** `schemas.ts associationPaymentCreateSchema (:612)`; `associations.service.ts payNextInstallment`; `apps/web/src/features/associations/forms.tsx`
- **Evidence:** schemas.ts:612 no requestId
- **Solution:** Same pattern as gold/expenses: optional `requestId` (UUID) in the create schema; `request_id UUID` column with unique partial index (user_id, request_id); look up first and return the existing record; ON CONFLICT DO NOTHING for races; forms send newRequestId() per opened form.
- **Steps:**
  1. Additive migration (column + partial unique index)
  2. Schema + service lookup-first + conflict handling
  3. Reuse across types -> 409
  4. Web forms send requestId
  5. Tests incl. PostgreSQL concurrency in CI
- **Effort assumptions:** Pattern already exists (gold_transactions, expense_transactions).
- **Acceptance criteria:**
  - Same requestId twice -> one record, one wallet movement, identical response
  - Two different requestIds with identical amount/date -> two records (legitimate)
  - Concurrent duplicates (PostgreSQL job) -> one record
  - A failed attempt can be retried with the same id
  - Another user's requestId never returns my record
- **Automated tests:** Retry; Concurrent retry (TEST_DATABASE_URL); Legitimate repeat with new id; Failure then retry; Isolation; Migration test: existing rows unchanged
- **Manual verification:** Double-click on the form saves once
- **Migration:** Additive: request_id UUID column + partial unique index; no data change.
- **Production impact:** Additive schema change on release.
- **Rollback / recovery:** Revert code; column/index are additive and can remain.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-022 — Duplicate-submission protection (requestId) for loans/debts and their repayments

**High** · Implementation · **Ready** · Risk Low · ~6 h (preliminary) · Depends on: PFM-041 · Release requires safety gate · Audit: AUD-05, AUD-05c

- **Problem:** Loans/debts and their repayments have no idempotency key; a retry, second tab or network failure can save the same money twice.
- **Impact:** Double-counted money in balances, reports and progress figures.
- **Affected:** `schemas.ts settlement create + repaymentCreateSchema (:429)`; `settlement.service.ts`
- **Evidence:** schemas.ts:429 no requestId
- **Solution:** Same pattern as gold/expenses: optional `requestId` (UUID) in the create schema; `request_id UUID` column with unique partial index (user_id, request_id); look up first and return the existing record; ON CONFLICT DO NOTHING for races; forms send newRequestId() per opened form.
- **Steps:**
  1. Additive migration (column + partial unique index)
  2. Schema + service lookup-first + conflict handling
  3. Reuse across types -> 409
  4. Web forms send requestId
  5. Tests incl. PostgreSQL concurrency in CI
- **Effort assumptions:** Pattern already exists (gold_transactions, expense_transactions).
- **Acceptance criteria:**
  - Same requestId twice -> one record, one wallet movement, identical response
  - Two different requestIds with identical amount/date -> two records (legitimate)
  - Concurrent duplicates (PostgreSQL job) -> one record
  - A failed attempt can be retried with the same id
  - Another user's requestId never returns my record
- **Automated tests:** Retry; Concurrent retry (TEST_DATABASE_URL); Legitimate repeat with new id; Failure then retry; Isolation; Migration test: existing rows unchanged
- **Manual verification:** Double-click on the form saves once
- **Migration:** Additive: request_id UUID column + partial unique index; no data change.
- **Production impact:** Additive schema change on release.
- **Rollback / recovery:** Revert code; column/index are additive and can remain.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-023 — Duplicate-submission protection (requestId) for certificate purchases and return receipts

**High** · Implementation · **Ready** · Risk Low · ~5 h (preliminary) · Depends on: PFM-041 · Release requires safety gate · Audit: AUD-05, AUD-05d

- **Problem:** Certificate purchases and return receipts have no idempotency key; a retry, second tab or network failure can save the same money twice.
- **Impact:** Double-counted money in balances, reports and progress figures.
- **Affected:** `certificates.service.ts`; `certificate schemas`
- **Evidence:** No request_id in bank_certificates/certificate_returns migrations
- **Solution:** Same pattern as gold/expenses: optional `requestId` (UUID) in the create schema; `request_id UUID` column with unique partial index (user_id, request_id); look up first and return the existing record; ON CONFLICT DO NOTHING for races; forms send newRequestId() per opened form.
- **Steps:**
  1. Additive migration (column + partial unique index)
  2. Schema + service lookup-first + conflict handling
  3. Reuse across types -> 409
  4. Web forms send requestId
  5. Tests incl. PostgreSQL concurrency in CI
- **Effort assumptions:** Pattern already exists (gold_transactions, expense_transactions).
- **Acceptance criteria:**
  - Same requestId twice -> one record, one wallet movement, identical response
  - Two different requestIds with identical amount/date -> two records (legitimate)
  - Concurrent duplicates (PostgreSQL job) -> one record
  - A failed attempt can be retried with the same id
  - Another user's requestId never returns my record
- **Automated tests:** Retry; Concurrent retry (TEST_DATABASE_URL); Legitimate repeat with new id; Failure then retry; Isolation; Migration test: existing rows unchanged
- **Manual verification:** Double-click on the form saves once
- **Migration:** Additive: request_id UUID column + partial unique index; no data change.
- **Production impact:** Additive schema change on release.
- **Rollback / recovery:** Revert code; column/index are additive and can remain.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-024 — Apply the approved overdraft policy: wallets may go negative (remove funds-only refusals)

**High** · Implementation · **Blocked** · Risk Medium · ~8 h (preliminary) · Depends on: PFM-025 · Blocked by: PFM-025 owner confirmation · Release requires safety gate · Audit: AUD-06

- **Problem:** Approved decision 1 allows negative balances everywhere, but assertWalletCovers() still refuses transfers (with fees), gold purchases, association payments, investment funding and savings-cloud deposits.
- **Impact:** Inconsistent behaviour between screens; the approved rule is not implemented.
- **Affected:** `wallet.service.ts assertWalletCovers()`; `associations.service.ts (2 calls)`; `gold.service.ts (2)`; `investments.service.ts (2)`; `investment-clouds.service.ts (1)`; `transfer.service.ts (1)`; `tests asserting INSUFFICIENT_FUNDS: association-partial-payments (4), gold-sales (1), investment-integration (1), transfer-fee-toggle (2)`
- **Evidence:** grep assertWalletCovers call sites (8); grep INSUFFICIENT_FUNDS in tests (8 assertions)
- **Solution:** Remove only the balance-sufficiency refusal; keep row locking where it serialises other checks; keep unrelated rules (card repayment <= outstanding, portfolio cash for buys, limits via PFM-017, amount/ownership validation). Update UI messages that promise a funds check.
- **Steps:**
  1. Confirm PFM-025 resolution
  2. Replace assertWalletCovers refusals; keep the lock if other checks depend on it
  3. Update the 8 test assertions to the new rule (do not delete tests — rewrite them to assert negative balances are allowed and reconciled)
  4. Update wallet-impact UI text and README
- **Effort assumptions:** No schema change.
- **Acceptance criteria:**
  - Each former refusal now saves and the wallet shows the negative balance
  - Portfolio cash, card repayment and limit rules unchanged
  - Balances reconcile (PFM-042)
- **Automated tests:** Per entry point: negative balance allowed, movement recorded once; Unrelated validation still refuses bad input
- **Manual verification:** Wallet page shows negative balance clearly
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert the commit (no data change; negative balances created meanwhile remain valid history).
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-025 — Resolve conflicts between the overdraft decision and earlier explicit requirements

**High** · Investigation · **Needs Investigation** · Risk Low · ~1 h (preliminary) · Depends on: none · Audit: AUD-06, DECISION-1

- **Problem:** Earlier task specifications explicitly required sufficient-funds checks (gold purchases: "Validate sufficient funds"; association payments: wallet must cover the payment). Decision 1 now says all wallets may go negative. Card wallets are already negative by design but have a limit policy (decision 2).
- **Impact:** Implementing decision 1 silently would contradict documented feature behaviour and tests.
- **Affected:** `gold.service.ts`; `associations.service.ts`; `README sections for gold/associations`
- **Evidence:** Gold feature spec (session 2026-10-17) and tests gold-sales.test.ts INSUFFICIENT_FUNDS; association-partial-payments.test.ts INSUFFICIENT_FUNDS (4)
- **Solution:** Owner confirms: (1) decision 1 overrides the earlier gold/association funds checks; (2) "all wallet types" excludes the card credit-limit policy (card limit stays governed by decision 2 / PFM-017); (3) whether a warning (not a refusal) should be shown when a payment makes a wallet negative.
- **Steps:**
  1. Present the three questions
  2. Record answers in the decision log
  3. Adjust PFM-024 scope
- **Effort assumptions:** Owner available.
- **Acceptance criteria:**
  - Three answers recorded
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner confirmation
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-026 — Reversal design per record type (trace callers, reports, exports, foreign keys)

**High** · Investigation · **Needs Investigation** · Risk Low · ~6 h (preliminary) · Depends on: none · Audit: AUD-07, DECISION-3

- **Problem:** Expenses, income, transfers, gold, certificates, loans/debts and association payouts are hard-deleted (copy only in audit_log). Two reversal models already exist: "reversed_at + filtered readers" (association payments, investments) and "reversal record table, source row removed" (card payments 0056).
- **Impact:** Without a per-type design, reversals could double-count (missed reader filter) or lose links.
- **Affected:** `DELETE call sites: expense_transactions (7), income_transactions (5), wallet_transfers (2), gold_transactions (2), bank_certificates (1), association_payouts (1)`; `wallet_movements view`; `reports, budgets, gamification, exports, import undo`
- **Evidence:** Audit F-08 grep counts; 69 queries read expense_transactions (association reversal analysis)
- **Solution:** For each type choose the model, list every reader that must change, FK impacts (e.g. expense fee rows, transfer fee expenses, linked records), import-undo behaviour, and edit behaviour (edits stay edits).
- **Steps:**
  1. Per type: callers, readers, FKs, exports
  2. Choose model with rationale
  3. Define what "actor" is recorded (user id from session)
  4. Owner review
- **Effort assumptions:** Static analysis.
- **Acceptance criteria:**
  - Design table approved; each type has a model, reader list and test list
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner approval
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-027 — Reverse instead of delete: expenses and income (including fee expenses)

**Medium** · Implementation · **Blocked** · Risk High · ~16 h (preliminary) · Depends on: PFM-026, PFM-041 · Blocked by: PFM-026 design approval · Release requires safety gate · Audit: AUD-07b, DECISION-3

- **Problem:** Deleting expenses and income (including fee expenses) removes them from history (approved decision 3 requires reversal with history).
- **Impact:** Lost financial history; reconciliation against bank statements is impossible after a delete.
- **Affected:** `expense.service.ts`; `income.service.ts`; `transactions.repo.ts`; `ledger readers`; `web expenses/income pages`
- **Evidence:** Audit F-08 (hard-delete call sites); PFM-026 design
- **Solution:** Implement the PFM-026 model: original kept and marked (reason, timestamp, actor), effects reversed exactly once in one transaction, excluded from active totals, visible in history; duplicate reversal -> 409; owner-only (RLS).
- **Steps:**
  1. Additive migration per PFM-026
  2. Service reverse function (lock row, check state, apply, record)
  3. Update every reader listed in PFM-026
  4. UI: reverse action + marked history
  5. Tests
- **Effort assumptions:** Preliminary; depends on PFM-026 reader counts.
- **Acceptance criteria:**
  - Reversed record visible and marked; excluded from balances, reports, dashboards, exports
  - Effects restored exactly once; concurrent reversal -> one success
  - Other user -> 404
  - Edits of active records unchanged
- **Automated tests:** Reversal per type; Duplicate and concurrent reversal; Totals/reports/export reconciliation; Isolation; Migration test (existing rows unchanged)
- **Manual verification:** Reverse from the UI at phone and desktop widths
- **Migration:** Additive (per PFM-026).
- **Production impact:** Additive schema change on release; no rewrite of existing rows.
- **Rollback / recovery:** Revert code; additive schema remains; reversed records stay valid history.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-028 — Reverse instead of delete: wallet transfers, routing card-destination transfers to the existing card reversal

**Medium** · Implementation · **Blocked** · Risk High · ~10 h (preliminary) · Depends on: PFM-026, PFM-041 · Blocked by: PFM-026 design approval · Release requires safety gate · Audit: AUD-07c, AUD-22, DECISION-3

- **Problem:** Deleting wallet transfers, routing card-destination transfers to the existing card reversal removes them from history (approved decision 3 requires reversal with history).
- **Impact:** Lost financial history; reconciliation against bank statements is impossible after a delete.
- **Affected:** `transfer.service.ts deleteTransfer`; `transfers.routes.ts:22`; `credit-card.service.ts reverseRepayment (reuse, no second implementation)`; `web transfers page`
- **Evidence:** Audit F-08 (hard-delete call sites); PFM-026 design
- **Solution:** Implement the PFM-026 model: original kept and marked (reason, timestamp, actor), effects reversed exactly once in one transaction, excluded from active totals, visible in history; duplicate reversal -> 409; owner-only (RLS).
- **Steps:**
  1. Additive migration per PFM-026
  2. Service reverse function (lock row, check state, apply, record)
  3. Update every reader listed in PFM-026
  4. UI: reverse action + marked history
  5. Tests
- **Effort assumptions:** Preliminary; depends on PFM-026 reader counts.
- **Acceptance criteria:**
  - Reversed record visible and marked; excluded from balances, reports, dashboards, exports
  - Effects restored exactly once; concurrent reversal -> one success
  - Other user -> 404
  - Edits of active records unchanged
- **Automated tests:** Reversal per type; Duplicate and concurrent reversal; Totals/reports/export reconciliation; Isolation; Migration test (existing rows unchanged)
- **Manual verification:** Reverse from the UI at phone and desktop widths
- **Migration:** Additive (per PFM-026).
- **Production impact:** Additive schema change on release; no rewrite of existing rows.
- **Rollback / recovery:** Revert code; additive schema remains; reversed records stay valid history.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-029 — Reverse instead of delete: gold purchases and sales

**Medium** · Implementation · **Blocked** · Risk High · ~10 h (preliminary) · Depends on: PFM-026, PFM-041 · Blocked by: PFM-026 design approval · Release requires safety gate · Audit: AUD-07d, DECISION-3

- **Problem:** Deleting gold purchases and sales removes them from history (approved decision 3 requires reversal with history).
- **Impact:** Lost financial history; reconciliation against bank statements is impossible after a delete.
- **Affected:** `gold.service.ts deletePurchase/deleteSale`; `gold report, admin held CTE, export`
- **Evidence:** Audit F-08 (hard-delete call sites); PFM-026 design
- **Solution:** Implement the PFM-026 model: original kept and marked (reason, timestamp, actor), effects reversed exactly once in one transaction, excluded from active totals, visible in history; duplicate reversal -> 409; owner-only (RLS).
- **Steps:**
  1. Additive migration per PFM-026
  2. Service reverse function (lock row, check state, apply, record)
  3. Update every reader listed in PFM-026
  4. UI: reverse action + marked history
  5. Tests
- **Effort assumptions:** Preliminary; depends on PFM-026 reader counts.
- **Acceptance criteria:**
  - Reversed record visible and marked; excluded from balances, reports, dashboards, exports
  - Effects restored exactly once; concurrent reversal -> one success
  - Other user -> 404
  - Edits of active records unchanged
- **Automated tests:** Reversal per type; Duplicate and concurrent reversal; Totals/reports/export reconciliation; Isolation; Migration test (existing rows unchanged)
- **Manual verification:** Reverse from the UI at phone and desktop widths
- **Migration:** Additive (per PFM-026).
- **Production impact:** Additive schema change on release; no rewrite of existing rows.
- **Rollback / recovery:** Revert code; additive schema remains; reversed records stay valid history.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-030 — Reverse instead of delete: certificates, loans/debts and their repayments, association payouts

**Medium** · Implementation · **Blocked** · Risk High · ~14 h (preliminary) · Depends on: PFM-026, PFM-041 · Blocked by: PFM-026 design approval · Release requires safety gate · Audit: AUD-07, DECISION-3

- **Problem:** Deleting certificates, loans/debts and their repayments, association payouts removes them from history (approved decision 3 requires reversal with history).
- **Impact:** Lost financial history; reconciliation against bank statements is impossible after a delete.
- **Affected:** `certificates.service.ts`; `settlement.service.ts`; `associations.service.ts deletePayout`
- **Evidence:** Audit F-08 (hard-delete call sites); PFM-026 design
- **Solution:** Implement the PFM-026 model: original kept and marked (reason, timestamp, actor), effects reversed exactly once in one transaction, excluded from active totals, visible in history; duplicate reversal -> 409; owner-only (RLS).
- **Steps:**
  1. Additive migration per PFM-026
  2. Service reverse function (lock row, check state, apply, record)
  3. Update every reader listed in PFM-026
  4. UI: reverse action + marked history
  5. Tests
- **Effort assumptions:** Preliminary; depends on PFM-026 reader counts.
- **Acceptance criteria:**
  - Reversed record visible and marked; excluded from balances, reports, dashboards, exports
  - Effects restored exactly once; concurrent reversal -> one success
  - Other user -> 404
  - Edits of active records unchanged
- **Automated tests:** Reversal per type; Duplicate and concurrent reversal; Totals/reports/export reconciliation; Isolation; Migration test (existing rows unchanged)
- **Manual verification:** Reverse from the UI at phone and desktop widths
- **Migration:** Additive (per PFM-026).
- **Production impact:** Additive schema change on release; no rewrite of existing rows.
- **Rollback / recovery:** Revert code; additive schema remains; reversed records stay valid history.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-031 — Retire the hard-delete endpoints superseded by reversals

**Medium** · Implementation · **Blocked** · Risk Medium · ~3 h (preliminary) · Depends on: PFM-028 · Blocked by: PFM-028 · Release requires safety gate · Audit: AUD-22

- **Problem:** DELETE /api/associations/:id/payments/:paymentId and DELETE /api/credit-cards/:id/repayments/:transferId still hard-delete; the web app no longer calls them.
- **Impact:** A second, history-losing way to undo a payment.
- **Affected:** `transactions.routes.ts`; `credit-cards.routes.ts`; `associations.service.ts deletePayment`; `credit-card.service.ts deleteRepayment`; `tests using them`
- **Evidence:** Web uses reverse endpoints only (AssociationsPage.tsx, CreditCardDetailPage.tsx)
- **Solution:** Return 410/redirect to the reversal (or route the call through the reversal); update tests that used the delete endpoints to use reversal.
- **Steps:**
  1. Confirm no client uses them (web, AI tools)
  2. Change endpoints
  3. Update tests
- **Effort assumptions:** No external API consumers.
- **Acceptance criteria:**
  - No route hard-deletes an association payment or card repayment
- **Automated tests:** Endpoints return the documented status; reversal tests unchanged
- **Manual verification:** None beyond tests
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert the commit.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-032 — Associations with recorded payments are cancelled, not deleted

**Medium** · Implementation · **Ready** · Risk Medium · ~6 h (preliminary) · Depends on: none · Release requires safety gate · Audit: AUD-08

- **Problem:** deleteAssociation() removes all payments (active and reversed) and their expenses.
- **Impact:** The reversal history the user asked to keep is lost on delete.
- **Affected:** `associations.repo.ts deleteAssociation`; `associations.service.ts`; `AssociationsPage.tsx`
- **Evidence:** associations.repo.ts deleteAssociation: DELETE FROM association_payments ... then associations
- **Solution:** Hard delete only when no payment/payout exists; otherwise offer "cancel" (status cancelled already allowed) which keeps records and stops reminders; decide whether cancelled associations count in totals (open question).
- **Steps:**
  1. Guard delete
  2. Cancel action + UI
  3. Reminders skip cancelled
  4. Tests
- **Effort assumptions:** Status value already exists in schema.
- **Acceptance criteria:**
  - Delete refused when records exist, with a pointer to cancel
  - Cancel keeps all payments visible and stops reminders
- **Automated tests:** Delete refused; Cancel keeps rows; Reminders skip cancelled; Isolation
- **Manual verification:** UI flow
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert the commit.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-033 — Send the "installment paid" notice again after a reversal and a new payment

**Low** · Implementation · **Ready** · Risk Low · ~3 h (preliminary) · Depends on: none · Release requires safety gate · Audit: AUD-19

- **Problem:** uq_credit_card_installment_events_paid allows one "paid" event per line ever.
- **Impact:** Missing confirmation notice after reverse + re-pay.
- **Affected:** `credit-card-installments.service.ts recordPaidLines`; `migration (index replacement)`
- **Evidence:** 0046: unique index (line_id) WHERE kind = 'paid'
- **Solution:** Allow a new paid event when the latest event for that line is payment_reversed; replace the unique index with an equivalent constraint on (line_id, sequence) or a check in code under a row lock.
- **Steps:**
  1. Design index change
  2. Additive migration (new index first, then drop old in a later release)
  3. Tests
- **Effort assumptions:** Small.
- **Acceptance criteria:**
  - Pay -> reverse -> pay yields two paid events and one new notice
- **Automated tests:** API test
- **Manual verification:** Notification appears
- **Migration:** Index replacement (two-step to stay backward compatible).
- **Production impact:** Index change on release.
- **Rollback / recovery:** Keep old index until the new code is stable; revert code.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched


## Phase 3 — Testing and delivery safety

### PFM-042 — Financial reconciliation test harness (invariants across modules)

**High** · Implementation · **Ready** · Risk Low · ~10 h (preliminary) · Depends on: PFM-040 · Audit: AUD-03, AUD-14

- **Problem:** Consistency is tested feature by feature; there is no single invariant check that would catch double counting across modules.
- **Impact:** Cross-module drift (wallets vs reports vs exports vs admin) can go unnoticed.
- **Affected:** `apps/api/test/reconciliation.test.ts (new)`; `helpers`
- **Evidence:** Existing per-feature reconciliation (transfer-fee-toggle.test.ts reconcile(), gold consistency tests)
- **Solution:** Seed a scenario touching every module (incl. reversals) and assert invariants: each wallet balance = raw table sum; card outstanding = -card wallet balance; association paid = active payments; gold held = purchases - sold grams; dashboard/report/export/admin totals equal the module figures; reversed items excluded everywhere.
- **Steps:**
  1. Seed builder
  2. Invariant assertions
  3. Run in CI (both jobs)
- **Effort assumptions:** Uses public API + read-only SQL.
- **Acceptance criteria:**
  - Harness fails when an invariant is broken (proven by a deliberate mutation)
  - Runs in < 60 s
- **Automated tests:** The harness
- **Manual verification:** None
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Revert.
- **Deployment:** Merge only.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-043 — Transaction-lifecycle regression suite (create, edit, reverse, re-create) per module

**Medium** · Implementation · **Ready** · Risk Low · ~8 h (preliminary) · Depends on: PFM-042 · Audit: AUD-03

- **Problem:** Lifecycle sequences across edits and reversals are tested unevenly.
- **Impact:** Regressions in edit/reverse paths.
- **Affected:** `apps/api/test/lifecycle.test.ts (new)`
- **Evidence:** Per-feature tests only
- **Solution:** Table-driven lifecycle tests reusing the reconciliation harness after each step.
- **Steps:**
  1. Define per-module lifecycle
  2. Assert invariants after each step
- **Effort assumptions:** Grows with PFM-027..030.
- **Acceptance criteria:**
  - Each module lifecycle passes with invariants after every step
- **Automated tests:** The suite
- **Manual verification:** None
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Revert.
- **Deployment:** Merge only.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-044 — Commit an end-to-end browser suite for the core journeys

**Medium** · Implementation · **Ready** · Risk Low · ~12 h (preliminary) · Depends on: PFM-040 · Audit: AUD-14

- **Problem:** Browser checks exist only as scratch scripts outside the repository.
- **Impact:** UI regressions undetected.
- **Affected:** `e2e/ (new, Playwright)`; `CI job`
- **Evidence:** No playwright/cypress in package.json files
- **Solution:** Port the session QA scripts (gold sales, association/card reversals) and add sign-up, expense, transfer, card purchase/payment; run against the production build with a throwaway PGlite server; phone + desktop, light + dark; assert no overflow and no console errors.
- **Steps:**
  1. Add Playwright
  2. Port scripts
  3. CI job
- **Effort assumptions:** Chromium only.
- **Acceptance criteria:**
  - Suite runs in CI < 10 min and fails on a broken journey
- **Automated tests:** The suite
- **Manual verification:** None
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Revert.
- **Deployment:** Merge only.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-045 — Coverage reporting for the shared engine and services

**Low** · Implementation · **Ready** · Risk Low · ~2 h (preliminary) · Depends on: PFM-040 · Audit: AUD-17

- **Problem:** Coverage unknown.
- **Impact:** Blind spots in money logic.
- **Affected:** `vitest.config.ts`; `CI`
- **Evidence:** No coverage configuration
- **Solution:** @vitest/coverage-v8 report in CI; thresholds later.
- **Steps:**
  1. Configure
  2. Publish artifact
- **Effort assumptions:** Report only first.
- **Acceptance criteria:**
  - Coverage artifact per CI run
- **Automated tests:** CI
- **Manual verification:** Read the first report
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Revert.
- **Deployment:** Merge only.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-046 — Run production migrations as an explicit, backed-up deploy step; app only checks schema version

**High** · Implementation · **Blocked** · Risk High · ~8 h (preliminary) · Depends on: PFM-002, PFM-003, PFM-040, PFM-047 · Blocked by: PFM-002, PFM-003 · Release requires safety gate · Audit: AUD-04

- **Problem:** Production applies migrations on the first request of a new function instance (bootstrap.ts:35); a failure means a full 503 outage and there is no automatic backup.
- **Impact:** Outage risk and no guaranteed restore point for every schema change.
- **Affected:** `apps/api/src/bootstrap.ts`; `apps/api/src/vercel.ts`; `apps/api/src/db/migrate.ts`; `CI deploy workflow (new)`; `README deployment section`
- **Evidence:** bootstrap.ts:35; README.md:55; migrate.ts advisory lock + checksum (keep)
- **Solution:** Deploy pipeline: backup/branch -> `npm run db:migrate` (owner-approved, manual trigger) -> deploy. In production createApplication() verifies schema_migrations is current and refuses to start otherwise; local PGlite keeps auto-apply.
- **Steps:**
  1. Schema-version check function
  2. Production flag disables auto-apply
  3. Manual-approval deploy workflow (environment protection)
  4. Runbook update
- **Effort assumptions:** Vercel + GitHub environments; provider from PFM-001.
- **Acceptance criteria:**
  - Production start never executes DDL
  - Pending migration -> deploy job fails before traffic shifts
  - Each migration run preceded by a recorded backup
- **Automated tests:** Integration: app start against a DB missing a migration -> clear error; Local auto-apply unchanged
- **Manual verification:** Dry run against a disposable branch
- **Migration:** None
- **Production impact:** Changes how production migrations are applied (configuration + workflow).
- **Rollback / recovery:** Re-enable auto-apply flag; no schema change.
- **Deployment:** Requires owner approval and a passed safety gate; first run against a disposable branch.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-047 — Backup and restore runbook with a restore drill

**High** · Documentation · **Blocked** · Risk Low · ~4 h (preliminary) · Depends on: PFM-001, PFM-002 · Blocked by: PFM-001, PFM-002 · Needs production access (owner) · Audit: AUD-16

- **Problem:** No written backup schedule or restore procedure.
- **Impact:** Unknown data-loss window.
- **Affected:** `docs/operations/backup-restore.md (new)`
- **Evidence:** README.md:55 only
- **Solution:** Document the provider's retention/PITR, pre-release backup steps, restore steps into a disposable target, verification queries and who approves; schedule a periodic drill.
- **Steps:**
  1. Write runbook from PFM-001/002 facts
  2. Perform one drill
  3. Record result
- **Effort assumptions:** Provider supports branching or pg_dump.
- **Acceptance criteria:**
  - Runbook reviewed
  - One drill recorded
- **Automated tests:** none (non-code task)
- **Manual verification:** Drill
- **Migration:** None
- **Production impact:** Read-only on production; restores only into disposable targets.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)


## Phase 4 — Reporting, performance and maintenance

### PFM-050 — Complete the data export (associations, cards, loans/debts, investments, clouds, reversals)

**Medium** · Implementation · **Blocked** · Risk Low · ~14 h (preliminary) · Depends on: PFM-027, PFM-028, PFM-029, PFM-030, PFM-032 · Blocked by: PFM-027 to PFM-030 and PFM-032 (reversed/cancelled records must exist first) · Release requires safety gate · Audit: AUD-09

- **Problem:** Export covers transactions, income, expenses, transfers, gold, certificates, accounts, categories, income sources only.
- **Impact:** Users' exported copy does not reconcile with card debt, associations or investments.
- **Affected:** `apps/api/src/import-export/export-data.ts`
- **Evidence:** export-data.ts table keys (audit F-10)
- **Solution:** One table per module from existing services (no second calculation); a status column for reversed/cancelled records.
- **Steps:**
  1. Tables per module
  2. Reconciliation test against module screens
- **Effort assumptions:** Preliminary.
- **Acceptance criteria:**
  - Every financial module exported; sums match screens for a seeded account
- **Automated tests:** Export reconciliation per module
- **Manual verification:** Open the XLSX
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-051 — Measure the daily job per step (duration, per-user cost)

**Medium** · Investigation · **Ready** · Risk Low · ~3 h (preliminary) · Depends on: none · Audit: AUD-10

- **Problem:** Daily job runs all users sequentially inside one 60 s function; actual durations unknown.
- **Impact:** Future timeouts → missed reminders/recurring.
- **Affected:** `admin.routes.ts:207-258`; `job_runs`
- **Evidence:** Sequential per-user loops (reminders, card reminders, recurring)
- **Solution:** Add per-step durations to job_runs.steps (local measurement first with seeded accounts).
- **Steps:**
  1. Seed N accounts locally
  2. Time each step
  3. Record
- **Effort assumptions:** Local PGlite timings indicative only.
- **Acceptance criteria:**
  - Per-step timings for 100 and 1,000 seeded accounts recorded
- **Automated tests:** none (non-code task)
- **Manual verification:** Review numbers
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-052 — Batch and resume the daily job

**Medium** · Implementation · **Needs Investigation** · Risk Medium · ~10 h (preliminary) · Depends on: PFM-051, PFM-041 · Release requires safety gate · Audit: AUD-10

- **Problem:** See PFM-051.
- **Impact:** Missed reminders at scale.
- **Affected:** `admin.routes.ts`; `reminders/recurring/credit-card services`; `job_runs`
- **Evidence:** PFM-051 measurements
- **Solution:** Cursor-based batches per step with job_runs progress; idempotent per user.
- **Steps:**
  1. Cursor column (additive)
  2. Batch loop with time budget
  3. Resume on next call
  4. Tests
- **Effort assumptions:** Preliminary until measured.
- **Acceptance criteria:**
  - Each invocation < 30 s at 1,000 seeded accounts
  - Retry after partial failure creates no duplicates
- **Automated tests:** Resume idempotency
- **Manual verification:** Admin system page shows progress
- **Migration:** Additive cursor column on job_runs.
- **Production impact:** Additive schema change on release.
- **Rollback / recovery:** Revert code; column stays.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-053 — Verify production connection limits and pooling

**Medium** · Investigation · **Blocked** · Risk Low · ~1 h (preliminary) · Depends on: PFM-001 · Blocked by: PFM-001 · Needs production access (owner) · Audit: AUD-15

- **Problem:** DATABASE_POOL_MAX defaults to 3 per instance; whether a pooled endpoint is used is unknown.
- **Impact:** Connection exhaustion at peak.
- **Affected:** `apps/api/src/config.ts:88`; `Vercel env (names only)`
- **Evidence:** config.ts:88
- **Solution:** Owner checks whether DATABASE_URL is the pooled endpoint and the plan's connection limit; record numbers.
- **Steps:**
  1. Check (owner)
  2. Record budget
- **Effort assumptions:** Owner access.
- **Acceptance criteria:**
  - Connection budget documented
- **Automated tests:** none (non-code task)
- **Manual verification:** Owner
- **Migration:** None
- **Production impact:** Read-only.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-054 — Route-level code splitting of the web app

**Medium** · Implementation · **Ready** · Risk Low · ~6 h (preliminary) · Depends on: PFM-044 · Release requires safety gate · Audit: AUD-11

- **Problem:** One 1,685 KB (424 KB gzip) bundle; no lazy routes.
- **Impact:** Slow first load on mobile.
- **Affected:** `apps/web/src/App.tsx`
- **Evidence:** dist/assets/index-*.js size; 0 lazy() in App.tsx
- **Solution:** React.lazy per route group.
- **Steps:**
  1. Split
  2. Measure
  3. E2E smoke
- **Effort assumptions:** No routing redesign.
- **Acceptance criteria:**
  - Initial JS < 200 KB gzip
  - All routes load (E2E)
- **Automated tests:** E2E smoke; Bundle-size check in CI
- **Manual verification:** Phone load test
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-055 — Upgrade development tooling with critical advisories (vitest, concurrently/shell-quote, tinypool)

**Medium** · Implementation · **Ready** · Risk Medium · ~4 h (preliminary) · Depends on: PFM-040 · Audit: AUD-12

- **Problem:** npm audit: 4 critical in dev/test tooling (not in the deployed bundle).
- **Impact:** Developer-machine risk.
- **Affected:** `package.json devDependencies`
- **Evidence:** npm audit 2026-10-18
- **Solution:** Upgrade on a branch; fix breaking config changes.
- **Steps:**
  1. Upgrade
  2. Full suite
- **Effort assumptions:** vitest major upgrade may need config changes.
- **Acceptance criteria:**
  - npm audit: no critical/high
- **Automated tests:** Full suite
- **Manual verification:** None
- **Migration:** None
- **Production impact:** None (dev only).
- **Rollback / recovery:** Revert lockfile.
- **Deployment:** Merge only.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-056 — Assess the runtime exceljs -> uuid advisory

**Low** · Investigation · **Ready** · Risk Low · ~2 h (preliminary) · Depends on: none · Audit: AUD-12

- **Problem:** Moderate advisory in a runtime dependency; npm suggests a downgrade (exceljs@3.4.0).
- **Impact:** Possibly unreachable.
- **Affected:** `import-export/writers.ts`; `node_modules/exceljs`
- **Evidence:** npm audit
- **Solution:** Check whether exceljs calls uuid v3/v5/v6 with a buffer; if unreachable document; else override uuid.
- **Steps:**
  1. Inspect usage
  2. Decide
- **Effort assumptions:** Static check.
- **Acceptance criteria:**
  - Documented reachability and decision
- **Automated tests:** none (non-code task)
- **Manual verification:** Review
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-057 — Show cash and card debt separately in dashboard and report totals

**Low** · Implementation · **Ready** · Risk Low · ~4 h (preliminary) · Depends on: none · Release requires safety gate · Audit: AUD-13

- **Problem:** totalWalletBalance nets card debt without saying so.
- **Impact:** Misread liquidity.
- **Affected:** `packages/shared/src/engine/dashboard-overview.ts:290`; `engine/monthly-report.ts:79`; `dashboard/report pages`
- **Evidence:** dashboard-overview.ts:290
- **Solution:** Add cash/bank total and card debt KPIs; keep the net; explanations in Arabic.
- **Steps:**
  1. Engine fields
  2. UI
  3. Tests
- **Effort assumptions:** No formula change.
- **Acceptance criteria:**
  - cash + card debt = existing total
- **Automated tests:** Engine unit test; Dashboard reconciliation
- **Manual verification:** Dashboard
- **Migration:** None
- **Production impact:** None while unreleased. On release: application behaviour only, no data change.
- **Rollback / recovery:** Revert.
- **Deployment:** Release only after the Phase 0 safety gate (PFM-002 backup verified, PFM-003 migration status known) and explicit owner approval; follow execution-checklist.md "Deployment".
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched

### PFM-058 — Tablet and accessibility pass (keyboard, screen reader, disabled-action reasons)

**Low** · Investigation · **Ready** · Risk Low · ~8 h (preliminary) · Depends on: PFM-044 · Audit: AUD-21

- **Problem:** Only 390 px and 1366 px were checked; disabled-action reasons live only in title attributes.
- **Impact:** Usability for some users.
- **Affected:** `web pages`; `e2e`
- **Evidence:** Session QA widths; Reversal buttons: disabled + title
- **Solution:** axe checks in E2E + manual keyboard pass; list fixes as follow-up tasks.
- **Steps:**
  1. axe in E2E
  2. Manual pass at 768/1024 px
  3. File fixes
- **Effort assumptions:** Fixes estimated separately.
- **Acceptance criteria:**
  - Findings list with severities
- **Automated tests:** axe in E2E
- **Manual verification:** Keyboard-only pass
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Not applicable.
- **Deployment:** No deployment (documentation / investigation / local tooling only).
- **Definition of Done:** Findings written into the task / decision log; Follow-up tasks updated (status, scope, estimate)

### PFM-059 — AI assistant: prompt-injection tests for direct execution

**Low** · Implementation · **Ready** · Risk Low · ~4 h (preliminary) · Depends on: none · Audit: AUD-20

- **Problem:** User-entered text reaches prompts; no adversarial tests (design itself verified sound).
- **Impact:** Low: own account, low-risk tools, opt-in.
- **Affected:** `apps/api/test/ai-actions.test.ts`; `ai.service.ts systemPrompt`
- **Evidence:** AI_LOW_RISK_TOOLS; ai.service.ts:457, 523-535
- **Solution:** Mocked-provider tests where injected instructions appear in descriptions; assert no executed action without an explicit user ask.
- **Steps:**
  1. Fixtures
  2. Assertions
- **Effort assumptions:** Mocked provider.
- **Acceptance criteria:**
  - Injected text never yields an executed action
- **Automated tests:** ai-actions additions
- **Manual verification:** None
- **Migration:** None
- **Production impact:** None.
- **Rollback / recovery:** Revert.
- **Deployment:** Merge only.
- **Definition of Done:** Code reviewed; diff limited to the task scope; Automated tests listed below added and passing locally (PGlite) and, once PFM-041 exists, in CI including the PostgreSQL job; Typecheck and lint clean; README / help text updated where behaviour changes; No production data, configuration or secrets touched
