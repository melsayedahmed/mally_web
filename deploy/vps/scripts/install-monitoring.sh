#!/usr/bin/env bash
# Install (or remove) the status page's unprivileged host collector. Run as root on the VPS from this checkout:
#   install-monitoring.sh install    the collector's user, its folder, and its timer (idempotent)
#   install-monitoring.sh remove     stop and remove the collector (the root monitor and the files it wrote stay)
#
#   /var/lib/mally-monitor            root 0755: status.json (monitor.sh, root), deploys.jsonl, restore-test.json
#   /var/lib/mally-monitor/host       mally-monitor 0755: host.json + history.jsonl (host-metrics.sh, NOT root)
# The API mounts /var/lib/mally-monitor read-only (docker-compose.yml). Nothing here gives any container the
# Docker socket, and the collector's user has no login, no password, no groups (not docker) and no capabilities.
# No restore test is scheduled (scripts/backup-restore-test.sh is run by a person when wanted).
# Not touched: nginx, the firewall, SSH, the Docker daemon, Tamleha, the database.
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
USER_NAME=mally-monitor
BASE=/var/lib/mally-monitor
UNITS=(mally-host-metrics.service mally-host-metrics.timer)
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }

case "${1:-}" in
  install)
    id "$USER_NAME" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin --user-group "$USER_NAME"
    passwd -l "$USER_NAME" >/dev/null 2>&1 || true
    install -d -o root -g root -m 0755 "$BASE"
    install -d -o "$USER_NAME" -g "$USER_NAME" -m 0755 "$BASE/host"
    for u in "${UNITS[@]}"; do install -o root -g root -m 0644 "$DIR/systemd/$u" "/etc/systemd/system/$u"; done
    systemctl daemon-reload
    systemctl enable --now mally-host-metrics.timer >/dev/null
    systemctl start mally-host-metrics.service
    echo "installed: $USER_NAME ($(id -u "$USER_NAME")), $(stat -c '%U %a' "$BASE/host") $BASE/host, timer: $(systemctl is-active mally-host-metrics.timer), last run: $(systemctl show mally-host-metrics.service -p Result --value)"
    ;;
  remove)
    systemctl disable --now mally-host-metrics.timer 2>/dev/null || true
    for u in "${UNITS[@]}"; do rm -f "/etc/systemd/system/$u"; done
    systemctl daemon-reload
    id "$USER_NAME" >/dev/null 2>&1 && userdel "$USER_NAME" 2>/dev/null || true
    echo "removed the collector (files in $BASE are kept)"
    ;;
  *) sed -n '2,4p' "$0"; exit 1 ;;
esac
