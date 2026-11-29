#!/usr/bin/env bash
# Docker publishes container ports with its own NAT rules, which run before UFW's: a "ports: 3000:80" is
# reachable from the internet even though UFW allows only 22/80/443 (security audit 2026-11-29, M4).
# This puts the firewall policy back in front of every container, in Docker's own hook chain DOCKER-USER
# (IPv4 and IPv6):
#
#   - replies to connections a container opened (RELATED,ESTABLISHED)      allowed
#   - NEW connections arriving on the public interface ($PUBLIC_IF)        dropped, unless their ORIGINAL
#                                                                          destination port is in ALLOW_PORTS
#   - everything else (loopback, host → container, container → internet)  untouched (RETURN to Docker)
#
# Not touched: INPUT (SSH, nginx on 80/443), UFW's rules, nginx, any compose file, any container. The host's
# nginx reaches the containers through 127.0.0.1 (Mally :8080, Tamleha :3000), which never enters on $PUBLIC_IF.
#
#   docker-firewall.sh status                 show the rules (read-only)
#   docker-firewall.sh apply                  install them (idempotent: the chain is rewritten as a whole)
#   docker-firewall.sh apply --revert-in 300  install, and remove them again after 300 s unless `confirm` is run
#   docker-firewall.sh confirm                keep them (cancels the pending revert)
#   docker-firewall.sh remove                 back to Docker's default (an empty DOCKER-USER: RETURN)
# Persistent: mally-docker-firewall.service runs `apply` after docker.service at every boot.
set -euo pipefail
PUBLIC_IF=${PUBLIC_IF:-eth0}
# Published ports that are MEANT to be reachable from the internet directly (none: both apps sit behind nginx).
ALLOW_PORTS=${ALLOW_PORTS:-}
TAG="mally-docker-firewall"
REVERT_UNIT=mally-docker-firewall-revert
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }

rules() { # $1 = iptables | ip6tables; prints the commands that build the chain
  local t=$1
  echo "$t -w -F DOCKER-USER"
  echo "$t -w -A DOCKER-USER -m conntrack --ctstate RELATED,ESTABLISHED -m comment --comment $TAG -j RETURN"
  for p in ${ALLOW_PORTS//,/ }; do
    echo "$t -w -A DOCKER-USER -i $PUBLIC_IF -p tcp -m conntrack --ctstate NEW --ctorigdstport $p -m comment --comment $TAG -j RETURN"
  done
  echo "$t -w -A DOCKER-USER -i $PUBLIC_IF -m conntrack --ctstate NEW -m comment --comment $TAG -j DROP"
  echo "$t -w -A DOCKER-USER -m comment --comment $TAG -j RETURN"
}

apply_rules() {
  for t in iptables ip6tables; do
    $t -w -n -L DOCKER-USER >/dev/null 2>&1 || $t -w -N DOCKER-USER
    # FORWARD must send traffic through DOCKER-USER first (Docker sets this up; checked, never assumed).
    $t -w -C FORWARD -j DOCKER-USER 2>/dev/null || $t -w -I FORWARD 1 -j DOCKER-USER
    while read -r cmd; do $cmd; done < <(rules "$t")
  done
  logger -t "$TAG" -p daemon.notice "applied: NEW on $PUBLIC_IF to containers dropped (allowed: ${ALLOW_PORTS:-none})" || true
}

remove_rules() {
  for t in iptables ip6tables; do
    $t -w -n -L DOCKER-USER >/dev/null 2>&1 || continue
    $t -w -F DOCKER-USER
    $t -w -A DOCKER-USER -j RETURN
  done
  logger -t "$TAG" -p daemon.notice "removed: DOCKER-USER back to RETURN" || true
}

status() {
  for t in iptables ip6tables; do echo "--- $t DOCKER-USER"; $t -w -S DOCKER-USER 2>/dev/null || echo "(no chain)"; done
  systemctl is-active "$REVERT_UNIT.timer" >/dev/null 2>&1 && echo "a revert is PENDING (run: $0 confirm)" || true
}

case "${1:-}" in
  status) status ;;
  apply)
    apply_rules
    if [ "${2:-}" = --revert-in ]; then
      secs=${3:?seconds}
      systemd-run --unit "$REVERT_UNIT" --on-active="${secs}s" --description "Revert the Docker firewall unless confirmed" \
        /bin/bash "$(readlink -f "$0")" remove >/dev/null
      echo "applied; it will be REMOVED in ${secs}s unless you run: $0 confirm"
    fi
    status ;;
  confirm) systemctl stop "$REVERT_UNIT.timer" 2>/dev/null && echo "confirmed: the revert is cancelled" || echo "no revert pending" ;;
  remove) remove_rules; status ;;
  *) sed -n '15,19p' "$0"; exit 2 ;;
esac
