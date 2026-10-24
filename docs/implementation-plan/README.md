# Audit Remediation — Implementation Roadmap

Planning package derived from the [18 October 2026 audit](../audit/2026-10-18/audit-report.md). **Nothing here has been implemented.** No application code, database schema, data or configuration was changed to produce it, and nothing was committed, pushed or deployed.

| File | Use |
|---|---|
| [`implementation-plan.md`](implementation-plan.md) | Decisions vs. code, phase order and rationale, dependency graph, execution order, release groups, risks, finding coverage, and every task in full. |
| [`backlog.json`](backlog.json) | Machine-readable tasks (all fields). |
| [`backlog.csv`](backlog.csv) | Same tasks for import into ClickUp or similar (UTF-8 with BOM, one row per task). |
| [`execution-checklist.md`](execution-checklist.md) | Safety gate, local preflight, implementation, testing, review and deployment checklists. |

## Where things stand

- **Production backup readiness is not verified.** The preflight of 18 October found no production database access on this machine and no backup records. Every task that is released to production, or that needs production access, waits for the safety gate (PFM-001 → PFM-002 → PFM-003, owner-run).
- **Local work is not blocked.** 23 tasks are *Ready* and can be built and tested against disposable local databases.
- Migrations `0054`–`0056` were pushed to `main`; whether production has applied them is unknown (PFM-003).

## Summary

46 tasks · **268 h preliminary** (single developer, excluding review waits and owner decisions).

| Phase | Hours | | Status | Critical | High | Medium | Low |
|---|---|---|---|---|---|---|---|
| 0 Safety and readiness | 8 | | Ready | – | 11 | 6 | 6 |
| 1 CI baseline + high-risk integrity | 62 | | Needs Investigation | – | 5 | 2 | – |
| 2 Transaction integrity + rules | 98 | | Blocked | 2 | 7 | 7 | – |
| 3 Testing and delivery safety | 44 | | **Total** | **2** | **23** | **15** | **6** |
| 4 Reporting, performance, maintenance | 56 | | | | | | |

Types: 32 implementation, 10 investigation, 2 verification, 2 documentation. "Critical" is used only for the production backup gate (PFM-001/002) because it blocks every release; no Critical defect was found by the audit.

## How to execute

1. **Owner track (start now, in parallel):** PFM-001 provider → PFM-002 verified backup and restore → PFM-003 migration status. Then answer the decisions: PFM-015 (which card flows count as new purchases; historical path bounds), PFM-025 (overdraft decision vs. earlier gold/association funds checks), PFM-026 (reversal model per record type; is import undo a delete?).
2. **Developer track (local only):** PFM-004 → PFM-040 → PFM-041, then PFM-010 → PFM-011 → PFM-012 → PFM-013, then PFM-020/021 → PFM-022/023, then PFM-042/043/044.
3. **After decisions:** cards (PFM-016/017/018), overdraft (PFM-024), reversals (PFM-028 → PFM-031, PFM-027, PFM-029, PFM-030, PFM-032, PFM-033).
4. **Releases** follow the groups in implementation-plan.md §6, each only after the safety gate and an explicit owner approval, using execution-checklist.md §F.
5. Phase 4 work after the releases above are stable.

## Safe to begin locally now (Ready, no production access)

PFM-004 test-DB guard · PFM-005 checklist adoption · PFM-040 CI · PFM-041 CI PostgreSQL (disposable service DB) · PFM-011 server clock · PFM-012 side-effect-free card reads · PFM-020..023 requestId · PFM-032 cancel instead of delete · PFM-033 paid notice · PFM-042 reconciliation harness · PFM-043 lifecycle suite · PFM-044 E2E · PFM-045 coverage · PFM-051 daily-job timing · PFM-054 code splitting · PFM-055 dev-tool upgrades · PFM-056 exceljs check · PFM-057 cash vs card debt · PFM-058 accessibility pass · PFM-059 AI injection tests.

(PFM-011/012 depend on the PFM-010 inventory, which is a short local investigation.)

## Waiting for the backup gate, production access or approval

- **Owner access to production (read-only):** PFM-001, PFM-002, PFM-003, PFM-014 (on a restored copy), PFM-047, PFM-053.
- **Owner decision:** PFM-015 → PFM-016/017/018; PFM-025 → PFM-024; PFM-026 → PFM-027..031, PFM-050.
- **Release requires the safety gate + approval:** every task whose deployment line says so (23 tasks), and PFM-046 (changes how production migrations run).

## Rules that apply to every task

No production data changes, no production migrations, no pushes or deployments without explicit instruction; never print secrets or connection strings; never reset, truncate or seed a non-disposable database; keep existing uncommitted work; report exact test counts and never count skipped tests as passed.
