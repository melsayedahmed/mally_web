# Mally on a VPS

Runs the whole app on one server with Docker: the site, the API, PostgreSQL, HTTPS, nightly
backups and the daily jobs. It replaces Vercel + Neon; the code is the same.

```
visitors ──HTTPS 443──▶ web (Caddy: Let's Encrypt, the React app)
                          └─ /api ─▶ app (Fastify API, migrations on start, news every 20 min)
                                      └─▶ postgres (Docker volume, not published to the internet)
                        backup ── nightly pg_dump → ./backups
                        cron   ── daily jobs 05:00 UTC (what Vercel Cron did)
```

## What you need

- A VPS: Ubuntu 24.04, 2 vCPU / 4 GB RAM or more (Frankfurt is close to Egypt).
- A domain, e.g. `mally.yourdomain.com`, with an **A record** pointing at the VPS IP.
  (`mally-finance.vercel.app` belongs to Vercel and can't point at your server.)
- SSH access with a key (password login off).

## 1. Prepare the server (once, as root)

```bash
apt-get update && apt-get -y upgrade
curl -fsSL https://get.docker.com | sh
ufw default deny incoming && ufw default allow outgoing
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp
ufw enable
```

Get the code (a private repository needs a GitHub deploy key or token):

```bash
git clone https://github.com/<you>/finance-management-system.git /opt/mally
cd /opt/mally/deploy/vps
cp .env.example .env && chmod 600 .env
nano .env     # APP_DOMAIN, POSTGRES_PASSWORD, CRON_SECRET, SMTP_USER, SMTP_PASS …
```

Generate each secret with `openssl rand -base64 36 | tr -d '/+=' | cut -c1-40`. Copy the other
values (email, AI keys) from Vercel → Settings → Environment Variables. Never leave a setting
empty (`NAME=`); comment it out so its default applies.

## 2. Database first, then your data

Start only PostgreSQL, so the app doesn't create an empty schema before the restore:

```bash
docker compose up -d postgres backup
```

From your computer, copy the backup (made with `pg_dump -Fc --no-owner -n public` from Neon,
or `scripts/dump-neon.sh`) and its `.counts` file, then restore:

```bash
scp ~/mally-backups/mally-<ts>.dump ~/mally-backups/mally-<ts>.counts root@<vps>:/opt/mally/deploy/vps/
ssh root@<vps> 'cd /opt/mally/deploy/vps && ./scripts/restore.sh mally-<ts>.dump'
```

It refuses a non-empty database, restores, and compares every table's row count with the
backup. Errors about `neon_superuser` and `schema "public" already exists` are expected.

## 3. Start everything

```bash
docker compose up -d --build      # first build: a few minutes
docker compose ps                 # app: healthy; web, cron, postgres, backup: running
curl https://<APP_DOMAIN>/api/health
```

Caddy gets the HTTPS certificate on the first request (the A record must already point here).
Then open the site, sign in, and check your data.

## 4. Switch from Vercel + Neon

Data written to Neon after your backup is not on the VPS. So at the switch:

1. Take a **fresh** backup from Neon, restore it on an empty database
   (`docker compose down` · `docker volume rm mally_pgdata` · step 2 again), then `docker compose up -d`.
2. Point users to the new domain: everyone signs in again once (cookies belong to a domain),
   installed apps (PWA) are reinstalled from the new address, and AI clients (MCP) use
   `https://<APP_DOMAIN>/api/mcp`.
3. Stop the old site writing to Neon (redirect `mally-finance.vercel.app` to the new domain, or
   pause the Vercel project). Keep Neon for a few days before deleting it.

## Behind an existing nginx

If the server already runs nginx on 80/443 (another site), leave it in charge of HTTPS:

1. In `.env`: `COMPOSE_FILE=docker-compose.yml:docker-compose.behind-proxy.yml`,
   `SITE_ADDRESS=http://<APP_DOMAIN>` and `WEB_PORT=8080` (a free local port).
   Caddy then serves plain HTTP on `127.0.0.1:8080` only.
2. Copy `nginx-site.conf.example` to `/etc/nginx/sites-available/zz-mally`, set the domain
   (and the port), enable it, `nginx -t && systemctl reload nginx`, then
   `certbot --nginx -d <APP_DOMAIN>`. The other sites' files are not touched.

## Updating

```bash
cd /opt/mally/deploy/vps && ./scripts/deploy.sh
```

It pulls `main`, builds, takes a verified backup (`backups/pre-deploy-*.dump`), and restarts.
New migrations apply when the app starts, exactly as on Vercel.

### Automatic deployment (GitHub Actions)

The `deploy` job in `.github/workflows/ci.yml` deploys every push to `main` once typecheck, lint, all four
test shards and the security job have passed — never pull requests, other branches or manual runs. It is
off until the repository variable `DEPLOY_ENABLED` is `true` (Settings → Secrets and variables → Actions →
Variables); set it to anything else to stop automatic deployments at once.

The runner logs in as `mally-deploy`: key only (no password), no shell, no terminal, no forwarding, not in
the docker group. Its key can run one root-owned script, `/usr/local/sbin/mally-ci-deploy` (a copy of
`scripts/ci-deploy.sh`), with `deploy <commit>`, `check <commit>` or `status`. For one commit it:

1. refuses — before changing anything — a commit that is not on `main`, older than the deployed one, adds or
   edits a **migration** (exit 3: back up, review and apply it by hand, then re-run the job), or changes
   infrastructure files (compose files, PostgreSQL config, backups, systemd units; exit 4: deploy by hand);
   also when `MAIL_DAILY_LIMIT` is not 0 or the server's checkout has local changes;
2. tags the running images `mally-app:prev-<commit>` / `mally-web:prev-<commit>` (the last 3 are kept);
3. moves the checkout to the commit, builds, takes a verified `backups/pre-deploy-*.dump`;
4. restarts app, web and cron (not PostgreSQL or backup) and checks: containers, `/api/health` with the
   database (public and local), the session endpoint, a protected route (401), a sign-in with an account
   that cannot exist (401), the web app, `MAIL_DAILY_LIMIT=0`, and that no migration ran;
5. on any failure puts the previous images and commit back and checks them again (exit 1). The database is
   never restored automatically; if migrations changed during the run, it stops without rolling back (exit 2).

It runs detached on the server, so a cancelled job or a dropped connection never stops it halfway. Logs:
`/var/log/mally-deploy/`; last result: `/var/lib/mally-deploy/last`.

Set up once (as root): `scripts/install-ci-deploy.sh install <public-key-file>`; after a change to
`ci-deploy.sh`: `scripts/install-ci-deploy.sh update` (the job refuses until then); undo:
`scripts/install-ci-deploy.sh remove`. GitHub secrets: `VPS_HOST`, `VPS_DEPLOY_KEY` (the private key, only
in GitHub), `VPS_KNOWN_HOSTS` (the server's pinned host key).

Roll back by hand to the previous version (same database; `<prev>` = the first 12 characters of its commit,
see `docker image ls mally-app`):

```bash
cd /opt/mally/deploy/vps && git -C /opt/mally reset --keep <prev>
docker image tag mally-app:prev-<prev> mally-app:latest
docker image tag mally-web:prev-<prev> mally-web:latest
docker compose up -d --no-build app web cron
```

## Backups

Recovery objectives: **RPO 24 hours** (nightly dump; take `--now` before risky work), **RTO about
1 hour** (restore below, ~10 seconds for today's 33 MB database plus checks).

| Copy | Where | Kept | Made by |
|---|---|---|---|
| 1. Nightly dump | `./backups/mally-*.dump` (root only) | 14 days | `backup` container, `BACKUP_AT_UTC` (01:30) |
| 2. Second copy | `/var/backups/mally/mirror/` (compared byte for byte) | 14 days | same run |
| 3. Encrypted | `/var/backups/mally/encrypted/{daily,weekly,monthly}/*.cms` | 14 / 8 / 12 | `mally-backup-encrypt.timer` (02:15 UTC) |
| 4. Off-server | the owner's Windows PC, `%USERPROFILE%\mally-backups\offsite\` | all | `windows/pull-backups.ps1` (Task Scheduler, daily) |
| 5. Event dumps | `./backups/{pre-deploy,pre-migration,pre-redeploy,manual}-*.dump` (+ mirror) | newest 5 and all < 30 days | `ci-deploy.sh` / `deploy.sh` / a person, before a deployment or migration |
| 6. Encrypted event archives | `/var/backups/mally/encrypted/events/*.cms` (pulled to Windows) | newest 24 and all < 1 year | `scripts/backup-retention.sh` (`mally-backup-retention.timer`, Sundays 03:00 UTC) |

- Encryption: `openssl cms`, AES-256-GCM, key wrapped for an RSA-4096 certificate. The server holds
  only the **public** certificate (`/etc/mally/backup-recipient.pem`); the private key exists only on
  the owner's Windows machine (`%USERPROFILE%\mally-backup-keys\backup-private.pem`; keep a copy of
  it offline, e.g. on a USB drive — without it the encrypted copies cannot be read).
- The Windows task test-decrypts every new file and compares its SHA-256 with the server's record.
- A backup now: `docker compose exec -T backup bash /backup-loop.sh --now` (dump + mirror + status).
- Nightly dumps older than 14 days are removed only after the new one is verified in both places, and the newest
  `BACKUP_MIN_KEEP` (3) are always kept.
- Event dumps (taken before deployments and migrations) are a separate class with their own policy
  (`scripts/backup-retention.sh`; dry run by default, `--apply` from the timer). An event dump older than 30 days,
  beyond the newest 5, is encrypted into `encrypted/events/` first and its plaintext copies are deleted only when:
  the newest nightly dump is ok and lists, its encrypted copy exists, a real restore test
  (`scripts/backup-restore-test.sh`, run by a person) passed within 8 days on a newer dump, and the archive parses.
  Otherwise nothing is deleted and `retention.json` says why. Install: copy the two `mally-backup-retention.*` units
  to `/etc/systemd/system`, `systemctl daemon-reload && systemctl enable --now mally-backup-retention.timer`.
- Storage alerts (`monitor.sh`): disk at 75%, backups above 20% of the disk, more than 20 event dumps, a failed
  or missing weekly retention run.

### Restore

Test restore (isolated, no network, in memory — never touches the live database):

```bash
docker run -d --name restore-test --network none --tmpfs /var/lib/postgresql   -e POSTGRES_USER=mally -e POSTGRES_DB=mally -e POSTGRES_PASSWORD=$(openssl rand -hex 16)   -v $PWD/initdb:/docker-entrypoint-initdb.d:ro -v $PWD/backups:/b:ro postgres:18
docker exec restore-test pg_restore -U mally -d mally --no-owner /b/<file>.dump   # then compare, then:
docker rm -f restore-test
```

From an encrypted copy (on Windows, Git Bash): `openssl cms -decrypt -binary -inform DER -inkey
backup-private.pem -in <file>.dump.cms -out <file>.dump`, check `sha256sum` against `<file>.dump.sha256`.

Real restore: `docker compose stop app cron`; restore into a **new** database
(`createdb`, `pg_restore --no-owner`), compare it, rename the current database aside (keep it), rename the
new one to `mally`, give its objects to the owner (`scripts/least-privilege.sql`, then `scripts/owner-separation.sql`;
`mally` is the bootstrap superuser, so never `REASSIGN OWNED BY mally`), run the `migrate` service, start `app cron`.

## Monitoring

`mally-monitor.timer` runs `scripts/monitor.sh` every 5 minutes: containers, health and database,
disk (< 75%), backup storage (< 20% of the disk), event dumps (≤ 20), retention run, memory, nightly backup (< 26 h), mirror, encrypted copy (< 27 h), daily jobs (< 26 h).
Alerts stay on the server: `journalctl -t mally-alert`, and `/var/lib/mally-monitor/status.json`
(pulled to Windows daily; a problem raises a Windows Application event, source `MallyBackup`).
No email or external message is sent.

### The admin status page (`/admin/system`)

The API mounts `/var/lib/mally-monitor` **read-only** at `/monitor` (no container ever gets the Docker socket):

| File | Written by | As | What |
| --- | --- | --- | --- |
| `host/host.json`, `host/history.jsonl` (30 days) | `scripts/host-metrics.sh` (`mally-host-metrics.timer`, 5 min) | `mally-monitor`, no root, no groups, sandboxed | OS, CPU, memory, disk, inodes, network, disk I/O, load, certificate |
| `status.json` | `scripts/monitor.sh` (`mally-monitor.timer`, 5 min) | root, only for what needs it | containers and their CPU/memory, Docker disk use (hourly), database sessions/locks (counts), backups, firewall, fail2ban, services, pending updates (hourly), timers, commits |
| `deploys.jsonl` | `ci-deploy.sh` (automatic), `scripts/record-deploy.sh` (manual) | root | every deployment's outcome |
| `release.json` | `scripts/monitor.sh` | root (read-only git) | the checkout's commit and its last 60 commit messages: the API publishes them as Latest updates once `deploys.jsonl` records that commit as deployed |
| `restore-test.json` | `scripts/backup-restore-test.sh` | root, **run by a person** (not scheduled) | the last real restore of a dump into a throwaway database |

Install or update the unprivileged collector (idempotent; touches nothing else): `bash scripts/install-monitoring.sh install`.
Record a manual deployment: `bash scripts/record-deploy.sh <commit> <previous> <exit> "<what happened>" [seconds] [time]`.

The API measures its own requests in memory (route templates, status, time — never addresses with ids, bodies,
headers, users or messages) and stores a sample every 5 minutes in `monitoring_samples` (30 days, like the database
samples). The page shows each check's state (healthy / warning / critical / unknown — a reading that is missing or
old is never healthy), its source, when it was read, and 24-hour / 7-day / 30-day history.

## Database roles

Since the owner separation (security audit 2026-11-29, M1; `scripts/owner-separation.sql`):

| Login / role | Used by | Can |
| --- | --- | --- |
| `mally` (superuser) | backups, `monitor.sh`, `audit-anchor.sh`, a person | everything; never the running API |
| `mally_owner` (`MIGRATION_DB_USER` / `MIGRATION_DB_PASSWORD` in `.env`) | the `migrate` service only (runs, then exits) | owns the schema: DDL, migrations |
| `mally_app` (`APP_DB_USER` / `APP_DB_PASSWORD`) | the API | data (via `mally_runtime`, migration 0124); BYPASSRLS for platform work (sign-in, admin, jobs) — the row access it had as the owner; owns nothing, no CREATE, no TRUNCATE, cannot touch the audit history |
| `pfm_app` (no login) | every user request (`SET LOCAL ROLE`) | that user's rows only (Row Level Security) |

The API starts with `MIGRATE_ON_START=false`: it verifies that every migration it knows is applied (and refuses to
start otherwise); `docker compose up` runs `migrate` first. The job refuses to run as a superuser unless
`MIGRATE_AS_SUPERUSER=true` (a brand-new install only, before the separation).

Switching an existing server (once; staging-tested 2026-11-29 on PostgreSQL 18): `SECURITY-ROLLOUT-2026-11-29.md`
step 3, i.e. `scripts/security-rollout.sh` (stop → verified dump → `owner-separation.sql` → `migrate` as
`mally_owner` → new images, each with its stop point and rollback). Undo: `scripts/security-rollout.sh rollback`
(ownership back FIRST: the previous release cannot start on a separated schema — it migrates on start and has no
CREATE on `public` any more).

## Keys

`app.env` holds two keys the API refuses to start without in production; `scripts/app-secrets.sh` creates only the
missing ones (`openssl rand -hex 32`), never replaces one, never prints one (`status` shows fingerprints: the
`security_events.hash_key` id and the two-step key id), and escrows both, encrypted to the backup certificate, into
`/var/backups/mally/encrypted/keys` (the Windows pull test-decrypts it).

| Key | Losing it | Replacing it (deliberately, never automatically) |
| --- | --- | --- |
| `SECURITY_LOG_SECRET` | older security-log rows can no longer be matched to an address/email (nothing else) | move the old value to `SECURITY_LOG_SECRET_PREVIOUS`, add a new one, recreate `app`, `app-secrets.sh escrow` |
| `MFA_ENCRYPTION_KEY` | every account with two-step verification must be reset (`node mfa-reset.mjs <email>`) | same with `MFA_ENCRYPTION_KEY_PREVIOUS`; secrets are re-sealed with the new key as they are used |

To read the escrow (Windows, private key only there): `openssl cms -decrypt -binary -inform DER -inkey backup-private.pem -in app-keys-….cms`
— print it only where nobody else sees the screen, and never paste it into a chat, ticket or file in git.
Before the separation (older installs): `scripts/least-privilege.sql` made `mally_app` the owner (rollback
`scripts/least-privilege-rollback.sql`).

## Looking inside

- Logs: `docker compose logs -f app` (or `web`, `cron`, `postgres`).
- SQL: `docker compose exec postgres psql -U mally mally`.
- From your computer (e.g. a GUI client): `ssh -L 5432:<postgres container IP>:5432 root@<vps>`, with the
  IP on the `mally_db` network (`docker inspect -f '{{.NetworkSettings.Networks.mally_db.IPAddress}}'
  mally-postgres-1`). The database port is never open to the internet. If the tunnel does not connect
  (an internal network), use `docker compose exec postgres psql` instead.

## Security notes

- Only 22, 80 and 443 are open. PostgreSQL is on the internal `db` network alone, with app and backup:
  web and cron cannot reach it, and it has no route out. `pg_hba.conf` accepts passwords (scram) from that
  network and from inside the container only. Docker publishes ports around UFW: never publish a Mally
  port without `127.0.0.1:`.
- Containers: no-new-privileges, all capabilities dropped (PostgreSQL keeps the five its entrypoint needs),
  read-only root filesystems for app / cron / web, CPU, memory and PID limits.
- Caddy (web) runs as uid 10001, not root, with no capabilities: ports 80/443 inside its container come
  from the `net.ipv4.ip_unprivileged_port_start=0` sysctl, and the image removes the base image's file
  capability from `/usr/bin/caddy` (an unprivileged process may not exec it under no-new-privileges).
  It writes only to its `caddy-data` / `caddy-config` volumes. The one-off `web-volumes` service hands
  volumes created while Caddy ran as root to uid 10001 (CAP_CHOWN only, no network), then does nothing.
- nginx (Mally's site file only): 30 requests/s per IP (burst 200), and 1 sign-in / registration /
  reset submission per second per IP (burst 20); over the limit → 429.
- `.env`, `backups/` and dumps are git-ignored; never commit them.
- Keep the server updated: `apt-get upgrade`, and `./scripts/deploy.sh` (it pulls newer base images).
