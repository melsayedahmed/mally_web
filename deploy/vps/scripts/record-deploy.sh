#!/usr/bin/env bash
# Record a MANUAL deployment in the deployment history the admin status page shows (automatic ones are recorded
# by ci-deploy.sh). Run as root on the VPS at the end of a manual deployment:
#   record-deploy.sh <commit> <previous commit> <exit code> "<what happened>" [duration seconds] [when, ISO-8601 UTC]
# exit code: 0 deployed · 1 failed and rolled back · 2 failed, not rolled back · 4 stopped before any change.
# Commit ids are full (40 hex). With a time, the entry is one rebuilt afterwards from the deploy logs (source "log").
# Writes one JSON line to /var/lib/mally-monitor/deploys.jsonl (no secrets: commit ids, outcome, a short note).
set -euo pipefail
HISTORY=${DEPLOY_HISTORY:-/var/lib/mally-monitor/deploys.jsonl}
commit=${1:?commit} previous=${2:-} code=${3:?exit code} message=${4:?message} duration=${5:-null} when=${6:-}
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "commit must be 40 hex characters"; exit 1; }
[[ -z "$previous" || "$previous" =~ ^[0-9a-f]{40}$ ]] || { echo "previous commit must be 40 hex characters"; exit 1; }
[[ "$code" =~ ^[0-9]+$ ]] || { echo "exit code must be a number"; exit 1; }
[[ "$duration" = null || "$duration" =~ ^[0-9]+$ ]] || { echo "duration must be whole seconds"; exit 1; }
[[ -z "$when" || "$when" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || { echo "time must be YYYY-MM-DDTHH:MM:SSZ"; exit 1; }
case "$code" in 0) r=deployed ;; 1) r=rolled_back ;; 4) r=needs_manual ;; *) r=failed ;; esac
src=recorded; [ -n "$when" ] && src=log
[ -d "$(dirname "$HISTORY")" ] || install -d -m 0755 "$(dirname "$HISTORY")"
jq -nc --arg at "${when:-$(date -u +%FT%TZ)}" --arg c "$commit" --arg p "$previous" --argjson e "$code" --arg r "$r" --arg m "${message:0:400}" --argjson d "$duration" --arg s "$src" \
  '{at:$at, kind:"manual", commit:$c, previous:(if $p=="" then null else $p end), exit:$e, result:$r, message:$m, duration_s:$d, source:$s}' >>"$HISTORY"
chmod 644 "$HISTORY"
echo "recorded: manual ${commit:0:12} $r ($src)"
