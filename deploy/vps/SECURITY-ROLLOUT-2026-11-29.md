# Security fixes of 2026-11-29: production rollout runbook

Seven fixes from the security audit of 2026-11-29, plus the review that followed (request scope, keys, rollback
safety: migration 0126). Implemented and tested locally (PGlite, and PostgreSQL 18 with production's exact role
layout: 182 tables owned by the app login at 0119); **nothing has been applied to production**. Every step below
needs the owner's explicit approval, given for that step. Tamleha shares the server: no step touches its containers,
its nginx site, its database or its compose project; the one shared piece (the firewall) keeps port 3000 open until
Tamleha confirms.

## Order, downtime, approvals

| # | Step | API downtime | Stop point | Rollback |
|---|------|--------------|------------|----------|
| 0 | Verified backup, real restore test, encrypted copy pulled and test-decrypted on Windows | none | any check fails | nothing changed |
| 1 | Push the security commit (CI's deploy job refuses it: migrations, exit 3 — expected) | none | CI tests red | `git revert` (nothing deployed) |
| 2 | Keys into `app.env` / `.env` (`app-secrets.sh generate`), escrow pulled to Windows | none | status not ok | delete the 4 lines (the running release ignores them) |
| 3 | `security-rollout.sh run`: dump → owner separation → migrations 0121–0126 → new images | **≈ 25–45 s** (measured pieces below); automatic rollback if the API is not healthy within 180 s (worst case ≈ 5 min) | every phase (D1–P7) | automatic; `security-rollout.sh rollback` |
| 4 | Docker firewall (`DOCKER-USER`), :3000 still allowed, 5-minute self-revert | none | outside check fails | `docker-firewall.sh remove` (or wait 5 min) |
| 5 | Backup retention: dry run, then the weekly timer | none | dry run surprising | disable the timer |
| 6 | Audit anchors timer | none | status not ok | disable the timer |
| 7 | Admin enrols two-step verification | none (admin pages ask for it from step 3) | — | `mfa-reset.mjs <email>` |

Why this order: the keys must exist before the new image starts (production refuses to start without them), and
the firewall, retention and anchor units point at files of the new checkout, which exist only after step 3.

## The commit (what goes in, what stays out)

The working tree also holds unrelated work in progress (freelance client deletion + migration 0120, the marketing
folder, a PDF). The security commit contains only the security files; the exact lists and the patch are prepared
(`security-files.txt`, `freelance-files.txt`, `mixed-files.txt`). In 14 mixed files (the migration index, `en.ts`,
12 tests that list migrations) only the freelance lines are left out. **0121–0126 do not depend on 0120** (0120 is a
single `GRANT DELETE … TO pfm_app` on the freelance tables; nothing in 0121–0126 refers to it). The runner applies
missing migrations by id, so 0120 can follow later as its own release (applied after 0126 on production, by
`mally_owner`, who will own those tables). Renumbering it to 0127 instead is the owner's call.

## 0. Backup (before anything that touches the database)

```bash
cd /opt/mally/deploy/vps
# NOT backup-loop.sh --now: after its dump it deletes nightly dumps older than BACKUP_KEEP_DAYS.
# Done 2026-11-29 10:35 UTC with /root/step0/step0.sh: one READ ONLY snapshot → pg_dump --snapshot + a checksum of
# every table and of the wallet balances → full restore into a network-less throwaway container → identical
# (182 tables, 166 867 rows) → encrypted to encrypted/events → pulled and test-decrypted on Windows.
bash scripts/backup-restore-test.sh                          # the official restore test of the newest nightly dump
cat /var/lib/mally-monitor/restore-test.json                 # "status":"ok", tables 182, last_migration 0119_…
systemctl start mally-backup-encrypt.service && cat /var/backups/mally/encrypted/.status   # ok …
```
Windows: `deploy\vps\windows\pull-backups.ps1`, then `pull.log` must say `verified <newest>`.
Stop if any of it fails. Not between 01:15–01:50 or 03:05–03:35 UTC (the nightly dump / encryption).

## 1. Push

Commit (security files only) and push to `main`. CI runs the tests; its deploy job stops with exit 3 (new
migrations) **before changing anything**: that is expected, the release is deployed by step 3. Stop if CI's tests fail.

## 2. Keys (prints nothing; never in git)

The checkout is still the previous release, so run the new scripts from the target's copy:
```bash
cd /opt/mally && git fetch && T=$(git rev-parse origin/main)
mkdir -p /root/security-rollout && git archive "$T" deploy/vps/scripts | tar -x -C /root/security-rollout --strip-components=2
APP_ENV=/opt/mally/deploy/vps/app.env DOT_ENV=/opt/mally/deploy/vps/.env bash /root/security-rollout/scripts/app-secrets.sh generate
APP_ENV=/opt/mally/deploy/vps/app.env DOT_ENV=/opt/mally/deploy/vps/.env bash /root/security-rollout/scripts/app-secrets.sh status
```
`generate` creates only what is missing (SECURITY_LOG_SECRET, MFA_ENCRYPTION_KEY in `app.env`; MIGRATION_DB_USER,
MIGRATION_DB_PASSWORD in `.env`), from `openssl rand -hex 32`, never replaces a value, prints fingerprints only,
and escrows the two keys encrypted to the backup certificate in `/var/backups/mally/encrypted/keys` (straight from
memory: no plaintext copy on the server; the server cannot decrypt it). Then on Windows run
`pull-backups.ps1`: it pulls `keys\`, test-decrypts with the private key, checks the format and SHA-256, deletes
the plaintext, and logs `verified app-keys-…`. Nothing restarts: the running release ignores the new variables.

Rollback: delete those four lines from `app.env` / `.env`.

## 3. Owner separation + code — the only step with downtime

```bash
cd /opt/mally && T=$(git rev-parse origin/main)
bash /root/security-rollout/scripts/security-rollout.sh preflight "$T"            # read-only, every precondition
setsid nohup bash /root/security-rollout/scripts/security-rollout.sh run "$T" > /dev/null 2>&1 &
tail -f /var/log/mally-deploy/security-rollout-*.log                              # SSH may drop: the run does not care
```
It runs on the server, not through the SSH session (SSH to this VPS drops connections), logs everything, and stops
itself at the first failure:

| Phase | What | Measured (PG 18 rehearsal / production history) | On failure |
|---|---|---|---|
| P1 | preflight: clean checkout, fast-forward, keys + escrow, `MIGRATION_DB_USER=mally_owner`, not separated yet, every table owned by `mally_app`, at < 0121, restore test < 24 h, encrypted backup ok, ≥ 5 GB free, API healthy, outside the backup windows | — | stop; nothing changed |
| P2 | `git merge --ff-only` (umask 022), tag `mally-app/web:prev-<sha12>`, build | minutes, **no downtime** | checkout + tags back; nothing else changed |
| D1 | **stop app + cron (API down)** | 2–10 s | start the old containers |
| D2 | `pg_dump -Fc` + `pg_restore --list` (after the stop: nothing newer exists) | 7–12 s (the last pre-migration dumps: 6.7 MB) | start the old containers |
| D3 | `owner-separation.sql`, one transaction; result checked (mally_owner owns all, mally_app nothing) | 0.4 s | start the old containers (transaction rolled back) |
| D4 | `docker compose run --rm --no-deps migrate` as mally_owner: the 6 migrations 0121–0126 | 2.4 s (+ container start; measured with 7 = 0120–0126, the rehearsal ran the working tree, which also had 0120) | full rollback |
| D5 | new app, `up --wait` (healthy), then `https://mally-finance.com/api/health` = 200 → **API up** | ≈ 10–20 s (boot + first 10 s healthcheck) | full rollback |
| D6 | web (Caddy) + cron, `up --wait`, `https://mally-finance.com/` = 200 | a few s of the web front | full rollback |
| P7 | 90 s stability: health 200 every 10 s, no container restart | — | full rollback |
| P8 | report: owners, roles, Tamleha's containers unchanged, downtime | — | — |

Expected API downtime D1→D5: **≈ 25–45 s** (the script records the real figure as `downtime_seconds`). Users see
the "server unreachable" state of the app for that time; the monitor will raise and clear an alert.

Full rollback (automatic, or `security-rollout.sh rollback`), in this order — the order matters:
1. stop app, cron, migrate;
2. ownership back to `mally_app` (`owner-separation-rollback.sql`, 0.3 s) — **before** the previous release
   starts: it migrates on start and, on a separated schema, fails with `permission denied for schema public`;
3. `security_events.hash_key` default `'legacy'` (whatever subset of 0121–0126 ran), so the previous release —
   which does not know the column — keeps writing security events (verified on PG 18);
4. `git reset --keep <prev>`, images `prev-<sha12>` → `latest`, `up --wait` app, then web + cron.
Migrations 0121–0126 stay (additive: tables, a nullable column, a defaulted column, triggers, grants; the previous
release ignores them; verified). Restore the D2 dump only if data is wrong — never as a routine rollback.

## 4. Docker firewall (M4) — :3000 stays open until Tamleha confirms

What it changes: Docker's own hook chain `DOCKER-USER` (IPv4 and IPv6) only. NEW connections arriving from the
internet on `eth0` to a container are dropped unless their published port is in `ALLOW_PORTS`; replies, loopback,
host → container and container → internet traffic are untouched. Not touched: SSH, UFW, nginx (80/443 are host
nginx, not Docker), any container or compose project.

Who is affected (production, 2026-11-29: Docker 29.4.2, iptables-nft backend, no daemon.json):

| Published to the internet | Today | With ALLOW_PORTS=3000 | After Tamleha's confirmation |
|---|---|---|---|
| `tamleha_frontend` 0.0.0.0:3000 / [::]:3000 | open | **open (unchanged)** | closed from outside; their sites keep working (nginx → `localhost:3000` is loopback) |
| `mally-web` 127.0.0.1:8080 | loopback only | unchanged | unchanged |
| every other container (Mally app/cron/postgres/backup, Tamleha django/celery/postgres/redis) | not published | unchanged | unchanged |
| a port published by mistake in the future | open to the world | **dropped** | dropped |

```bash
cd /opt/mally/deploy/vps
powershell -File deploy\vps\windows\firewall-check.ps1          # Windows, BEFORE: baseline (2026-11-29: 15/15 ok)
mkdir -p /etc/mally && echo 'ALLOW_PORTS=3000' > /etc/mally/docker-firewall.env
ALLOW_PORTS=3000 bash scripts/docker-firewall.sh apply --revert-in 300
powershell -File deploy\vps\windows\firewall-check.ps1          # Windows, AFTER: must be identical (all ok)
bash scripts/docker-firewall.sh confirm
cp systemd/mally-docker-firewall.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable mally-docker-firewall.service
```
Stop point: the outside check differs from the baseline → do nothing; the rules remove themselves after 5 minutes
(or `docker-firewall.sh remove` at once). Rollback later: `systemctl disable mally-docker-firewall` +
`docker-firewall.sh remove`.
After Tamleha confirms :3000 need not be public: `rm /etc/mally/docker-firewall.env && systemctl restart mally-docker-firewall`,
then `firewall-check.ps1 -Port3000 Closed` (their two sites must still answer 200).

## 5. Backup retention (M7)

```bash
cd /opt/mally/deploy/vps
bash scripts/backup-retention.sh            # dry run: what would be archived/deleted, and why or why not
cp systemd/mally-backup-retention.* /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now mally-backup-retention.timer
docker compose up -d backup                 # loads the new backup-loop.sh (min-keep guard); postgres is not restarted
```
Nothing is deleted unless a real restore test of a newer dump passed within 8 days (step 0 makes one), the nightly
dump and its encrypted copy are ok, and the event dump was archived encrypted first. Stop if the dry run lists
anything unexpected. Rollback: `systemctl disable --now mally-backup-retention.timer` (archives stay).

## 6. Audit anchors (M2)

```bash
cp systemd/mally-audit-anchor.* /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now mally-audit-anchor.timer
systemctl start mally-audit-anchor.service && cat /var/lib/mally-monitor/audit-integrity.json   # "status":"ok"
```
The first anchors seal rows older than 10 minutes. Windows pulls `audit-anchors.jsonl` daily and alarms if an earlier
line changes. Rollback: `systemctl disable --now mally-audit-anchor.timer` (the append-only triggers stay).

## 7. Admin two-step verification (H4)

Settings → Account → Two-step verification: password, the setup key into the authenticator app, a first code, save
the 10 recovery codes. Other sessions are signed out. Lost phone and codes:
`docker compose exec app node mfa-reset.mjs <email>` (on the server only).
