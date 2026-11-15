#!/usr/bin/env bash
# Update the VPS to the latest main: pull, build, back up the database, restart.
#   cd /opt/mally/deploy/vps && ./scripts/deploy.sh
# The app applies new migrations when it starts, so a verified backup is taken right before it.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
export PGPASSWORD="${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}"

git -C ../.. pull --ff-only
echo "deploying $(git -C ../.. log -1 --format='%h %s')"
docker compose build --pull app web

if [ -n "$(docker compose ps -q postgres 2>/dev/null)" ]; then
  mkdir -p backups
  file="backups/pre-deploy-$(date -u +%Y%m%d-%H%M%S).dump"
  docker compose exec -T -e PGPASSWORD postgres pg_dump -U "${POSTGRES_USER:-mally}" -d "${POSTGRES_DB:-mally}" -Fc --no-owner > "$file.part"
  docker compose exec -T postgres pg_restore --list < "$file.part" > /dev/null
  mv "$file.part" "$file"
  echo "backup before deploy: $file ($(du -h "$file" | cut -f1))"
fi

docker compose up -d --remove-orphans
for _ in $(seq 1 40); do
  [ "$(docker compose ps app --format '{{.Health}}')" = healthy ] && break
  sleep 3
done
docker compose ps
curl -fsS "https://${APP_DOMAIN}/api/health" && echo && echo "deploy ok"
