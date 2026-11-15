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

## Backups

- Nightly at `BACKUP_AT_UTC` into `./backups`, kept `BACKUP_KEEP_DAYS` days (`docker compose logs backup`).
- **Copy them off the server** (a backup on the same disk is not enough), e.g. a daily
  `rsync -a root@<vps>:/opt/mally/deploy/vps/backups/ ~/mally-backups/vps/` from another machine.
- Restore one: `docker compose stop app cron`, drop the volume as in step 4.1, `./scripts/restore.sh backups/<file>.dump`.

## Looking inside

- Logs: `docker compose logs -f app` (or `web`, `cron`, `postgres`).
- SQL: `docker compose exec postgres psql -U mally mally`.
- From your computer (e.g. a GUI client): `ssh -L 5432:<postgres container IP>:5432 root@<vps>` —
  the database port is never open to the internet.

## Security notes

- Only 22, 80 and 443 are open. PostgreSQL accepts only the containers on the compose network (`pg_hba.conf`).
- `.env`, `backups/` and dumps are git-ignored; never commit them.
- Keep the server updated: `apt-get upgrade`, and `./scripts/deploy.sh` (it pulls newer base images).
