# Execution Checklist

Use for every task in [`backlog.json`](backlog.json). Copy the relevant sections into the pull request. A box that cannot be ticked is a stop, not a warning.

## A. Mandatory safety gate (before any work that could affect financial data)

Required before **releasing** anything marked "Release requires safety gate", and before **any** task that needs production access.

- [ ] **Provider known** (PFM-001): provider, project, production branch and retention window recorded in the decision log — no URLs, passwords or tokens written anywhere.
- [ ] **Recent backup exists** (PFM-002): name and timestamp recorded; newer than the last production write before this release.
- [ ] **Backup restores** (PFM-002): restored into a disposable target (never over production); read-only row counts match production counts taken at the same time.
- [ ] **Migration status known** (PFM-003): applied migration ids and deployed commit recorded (read-only query or restored copy).
- [ ] **Owner approval** for this specific release, recorded with date.
- [ ] A local development backup (`apps/api/data/pfm*`) is **not** accepted as evidence for any box above.

If any box is unticked: build and test locally only; do not deploy, migrate or connect to production.

## B. Local preflight (every task)

- [ ] `git status` reviewed; existing uncommitted work kept (never reset, discard or revert someone else's changes).
- [ ] Working on a branch, not `main`.
- [ ] Free disk space checked (`(Get-PSDrive C).Free`); PostgreSQL/Docker suites only when there is room (≥ 5 GB recommended), otherwise leave them to CI.
- [ ] `DATABASE_URL` is **not** set in the shell; `TEST_DATABASE_URL`, if set, points to a disposable local `*_test` database (PFM-004 enforces this once merged).
- [ ] Dev server (`npm run dev`) stopped before writing a migration (it auto-applies migrations to the local database); local database backed up (`apps/api/data/pfm.backup-before-<id>-<timestamp>`) before restarting it.
- [ ] Task status is **Ready** (or the investigation it depends on is closed and approved).
- [ ] No secrets will be printed: when checking configuration, print variable **names** only.

## C. Implementation

- [ ] Scope limited to the task; unrelated audit items untouched.
- [ ] Business rules enforced in the API/service layer (frontend checks are convenience only).
- [ ] Every money change runs in one database transaction; rows that guard a rule are locked (`FOR UPDATE`) before the check.
- [ ] Ownership: data routes run in the request transaction under RLS; composite `(user_id, id)` foreign keys for new references.
- [ ] Idempotency: money-creating endpoints accept a `requestId`; repeats return the first result.
- [ ] Migrations are additive and backward compatible (old code keeps working on the new schema); no `DROP`/`TRUNCATE`/data rewrite; new migration id appended to the migration-list assertions in tests.
- [ ] Dates that change state come from the server clock only; client dates are validated display filters.
- [ ] One implementation per rule (no second formula for card figures, gold cost, association totals…).
- [ ] Arabic messages clear; RTL layout; phone (390 px) and desktop widths checked when UI changes.

## D. Testing (report exact numbers; skipped ≠ passed)

- [ ] New tests for the acceptance criteria, including the failure and attack cases (other user's ids, duplicates, concurrent requests, boundary dates).
- [ ] `npm run typecheck` and `npm run lint` clean.
- [ ] Relevant test files first, then `npm test` (full suite) — record files / passed / failed / skipped.
- [ ] Concurrency tests that need `TEST_DATABASE_URL` executed in CI (PFM-041) — not claimed from local PGlite runs.
- [ ] Reconciliation harness (PFM-042, once it exists) green before and after.
- [ ] `npm run build:vercel` succeeds when web or API code changed.
- [ ] Browser check of affected screens against a throwaway database (light/dark, phone/desktop, no horizontal overflow, no console errors) — throwaway servers and databases removed afterwards, including leftover node processes on their ports.

## E. Review

- [ ] Diff read end to end; no debug code, no secrets, no unrelated formatting churn.
- [ ] Migration reviewed by a second person (or the owner) for additivity and lock impact.
- [ ] README / help text updated where behaviour changed.
- [ ] Backlog task updated (status, actual hours, follow-ups).

## F. Deployment (only with section A complete)

- [ ] Release contents match one release group in implementation-plan.md §6.
- [ ] Backup taken immediately before the release and recorded (name, timestamp).
- [ ] Migrations applied by the explicit step (PFM-046) — or, until it exists, the owner confirms the first-request auto-apply risk for this release.
- [ ] Post-deploy smoke: sign in, one expense, one transfer, card page, association page, gold page, dashboard and monthly report figures unchanged for an unaffected account.
- [ ] Rollback path known: code revert (all planned migrations are additive; no down-migrations), restore from the recorded backup only with owner approval.
- [ ] Nothing pushed or deployed by an assistant without an explicit instruction for that release.
