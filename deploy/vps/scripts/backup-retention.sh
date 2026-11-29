#!/usr/bin/env bash
# Host job (systemd: mally-backup-retention.timer, weekly; or by a person). The retention policy for the
# database dumps that are NOT the nightly ones: the "event" dumps taken before a deployment or a migration
# (pre-deploy-*, pre-migration-*, pre-redeploy-*, manual-*), which nothing else ever removes.
#
#   Nightly dumps (mally-*.dump)   untouched here: the backup container keeps BACKUP_KEEP_DAYS (14) and never
#                                  deletes before a newer one is verified (scripts/backup-loop.sh). Only reported.
#   Event dumps                    kept on the server: always the newest EVENT_KEEP_MIN (5), and every one younger
#                                  than EVENT_KEEP_DAYS (30). An older one is first ARCHIVED, encrypted for the
#                                  off-server copy (encrypted/events/, pulled to Windows like the nightly ones),
#                                  and only then its plaintext copies (backups/ and mirror/) are deleted.
#   Encrypted event archives       the newest EVENT_ENC_KEEP (24) are kept, and nothing younger than a year.
#
# Nothing is deleted unless ALL of these hold (otherwise the run only reports what is waiting, and why):
#   1. the newest nightly dump is marked ok by the backup job, is newer than everything to be deleted, and its
#      archive lists (pg_restore --list, in a throwaway container without network);
#   2. its encrypted copy exists (backup-encrypt.sh status ok, same dump);
#   3. a REAL restore test (scripts/backup-restore-test.sh, run by a person — it is not scheduled) passed within
#      RESTORE_MAX_AGE_DAYS (8) on a dump newer than everything to be deleted;
#   4. the dump to delete is not the newest of its kind, and its encrypted archive was written and parses.
#
#   backup-retention.sh            dry run: prints the plan, deletes nothing (the default)
#   backup-retention.sh --apply    applies the plan (what the timer runs)
# Result: /var/lib/mally-monitor/retention.json (read by monitor.sh) and the journal (journalctl -t mally-retention).
# Prints no secrets. Never touches the live database, the nightly dumps, or Tamleha.
set -uo pipefail
umask 077
export LC_ALL=C
VPS=${VPS:-/opt/mally/deploy/vps}
SRC=${SRC:-$VPS/backups}
MIRROR=${MIRROR:-/var/backups/mally/mirror}
ENC_DIR=${ENC_DIR:-/var/backups/mally/encrypted}
CERT=${CERT:-/etc/mally/backup-recipient.pem}
OUT=${OUT:-/var/lib/mally-monitor}
IMAGE=postgres:${PG_MAJOR:-18}
EVENT_KEEP_MIN=${EVENT_KEEP_MIN:-5}
EVENT_KEEP_DAYS=${EVENT_KEEP_DAYS:-30}
EVENT_ENC_KEEP=${EVENT_ENC_KEEP:-24}
EVENT_ENC_KEEP_DAYS=${EVENT_ENC_KEEP_DAYS:-365}
RESTORE_MAX_AGE_DAYS=${RESTORE_MAX_AGE_DAYS:-8}
EVENT_RE='^(pre-deploy|pre-migration|pre-redeploy|manual)-.*\.dump$'
# Test hook: the docker command used for pg_restore --list (the real one by default).
DOCKER=${DOCKER:-docker}

APPLY=false
case "${1:-}" in --apply) APPLY=true ;; ''|--dry-run) ;; *) grep '^#   backup-retention' "$0"; exit 2 ;; esac

now=$(date +%s)
log() { echo "$(date -u +%FT%TZ) $*"; command -v logger >/dev/null && logger -t mally-retention -p daemon.notice "$*" || true; }
warn() { echo "$(date -u +%FT%TZ) WARNING $*" >&2; command -v logger >/dev/null && logger -t mally-retention -p daemon.err "$*" || true; }
mtime() { stat -c %Y "$1"; }
# "2026-11-28T01:30:07Z" (or any date(1) input) → epoch seconds; 0 when unreadable.
epoch() { date -u -d "$1" +%s 2>/dev/null || echo 0; }
# A field of our own compact JSON files ({"status":"ok",...}); no jq needed.
jfield() { sed -n "s/.*\"$2\":\"\\([^\"]*\\)\".*/\\1/p" "$1" 2>/dev/null | head -1; }

blocked=()        # why nothing can be deleted this run
planned=()        # event dumps that will be (or would be) archived and deleted
deleted=0; archived=0; freed=0
status=ok

# ---------------------------------------------------------------- what is there
mapfile -t events < <(find "$SRC" "$MIRROR" -maxdepth 1 -type f -printf '%f\n' 2>/dev/null | grep -E "$EVENT_RE" | sort -u)
# Newest first, by the modification time of whichever copy exists.
ev_time() { local f; for d in "$SRC" "$MIRROR"; do [ -f "$d/$1" ] && { mtime "$d/$1"; return; }; done; echo 0; }
mapfile -t events < <(for e in "${events[@]}"; do [ -n "$e" ] && printf '%s %s\n' "$(ev_time "$e")" "$e"; done | sort -rn | awk '{print $2}')
nightly_count=$(find "$SRC" -maxdepth 1 -type f -name 'mally-*.dump' | wc -l)

i=0; newest_candidate=0
for e in "${events[@]}"; do
  i=$((i + 1)); t=$(ev_time "$e"); age_d=$(( (now - t) / 86400 ))
  if [ "$i" -le "$EVENT_KEEP_MIN" ] || [ "$age_d" -lt "$EVENT_KEEP_DAYS" ]; then continue; fi
  planned+=("$e"); [ "$t" -gt "$newest_candidate" ] && newest_candidate=$t
done

# ---------------------------------------------------------------- the safety conditions
if [ ${#planned[@]} -gt 0 ]; then
  # 1. The newest nightly dump: ok, newer than every candidate, and its archive lists.
  read -r bst bts bname < "$SRC/.status" 2>/dev/null || bst=missing
  if [ "$bst" != ok ] || [ ! -s "$SRC/${bname:-none}" ]; then
    blocked+=("nightly backup status is ${bst} (needs ok)")
  else
    [ "$(mtime "$SRC/$bname")" -gt "$newest_candidate" ] || blocked+=("the newest nightly dump ${bname} is not newer than the dumps to delete")
    "$DOCKER" run --rm --network none --pull never -v "$SRC/$bname:/d.dump:ro" "$IMAGE" pg_restore --list /d.dump >/dev/null 2>&1 \
      || blocked+=("pg_restore --list failed on ${bname}")
  fi
  # 2. Its encrypted copy.
  read -r est _ ename < "$ENC_DIR/.status" 2>/dev/null || est=missing
  if [ "$est" != ok ] || [ "${ename:-}" != "${bname%.dump}" ] || [ ! -s "$ENC_DIR/daily/${ename:-none}.dump.cms" ]; then
    blocked+=("encrypted copy of ${bname:-the nightly dump} not confirmed (status ${est} ${ename:-})")
  fi
  # 3. A real restore test, recent, of a dump newer than every candidate.
  rt="$OUT/restore-test.json"
  rst=$(jfield "$rt" status); rat=$(epoch "$(jfield "$rt" tested_at)"); rdump=$(jfield "$rt" dump)
  if [ "$rst" != ok ]; then
    blocked+=("no passing restore test (run scripts/backup-restore-test.sh)")
  elif [ $(( (now - rat) / 86400 )) -ge "$RESTORE_MAX_AGE_DAYS" ]; then
    blocked+=("the last passing restore test is older than ${RESTORE_MAX_AGE_DAYS} days (run scripts/backup-restore-test.sh)")
  else
    # The tested dump is named mally-YYYYMMDD-HHMMSS.dump: compare its time with the candidates'.
    ts=$(sed -n 's/^mally-\([0-9]\{8\}\)-\([0-9]\{2\}\)\([0-9]\{2\}\)\([0-9]\{2\}\)\.dump$/\1 \2:\3:\4/p' <<<"$rdump")
    { [ -n "$ts" ] && [ "$(epoch "$ts UTC")" -gt "$newest_candidate" ]; } || blocked+=("the restore-tested dump ${rdump:-?} is not newer than the dumps to delete")
  fi
  [ -s "$CERT" ] || blocked+=("recipient certificate missing (cannot archive before deleting)")
fi

# ---------------------------------------------------------------- archive, then delete
mkdir -p "$ENC_DIR/events" && chmod 700 "$ENC_DIR/events"
archive() { # encrypt one event dump for the off-server copy; 0 when the archive exists and parses
  local name=$1 src="" out="$ENC_DIR/events/$1.cms"
  [ -s "$out" ] && openssl cms -cmsout -print -inform DER -in "$out" >/dev/null 2>&1 && return 0
  for d in "$SRC" "$MIRROR"; do [ -s "$d/$name" ] && { src="$d/$name"; break; }; done
  [ -n "$src" ] || return 1
  openssl cms -encrypt -binary -aes-256-gcm -recip "$CERT" -in "$src" -outform DER -out "$out.part" >/dev/null 2>&1 || { rm -f "$out.part"; return 1; }
  openssl cms -cmsout -print -inform DER -in "$out.part" >/dev/null 2>&1 || { rm -f "$out.part"; return 1; }
  mv "$out.part" "$out"
  echo "$(sha256sum "$src" | cut -d' ' -f1)  $name" > "$ENC_DIR/events/$name.sha256"
  archived=$((archived + 1))
}

if [ ${#planned[@]} -gt 0 ] && [ ${#blocked[@]} -eq 0 ]; then
  for e in "${planned[@]}"; do
    if ! $APPLY; then log "would archive and delete: $e ($(( (now - $(ev_time "$e")) / 86400 )) days old)"; continue; fi
    if ! archive "$e"; then warn "archive failed, kept: $e"; status=failed; continue; fi
    for d in "$SRC" "$MIRROR"; do
      if [ -f "$d/$e" ]; then freed=$((freed + $(stat -c %s "$d/$e"))); rm -f -- "$d/$e"; fi
    done
    deleted=$((deleted + 1)); log "archived (encrypted/events/$e.cms) and deleted the plaintext copies: $e"
  done
elif [ ${#planned[@]} -gt 0 ]; then
  for b in "${blocked[@]}"; do log "kept ${#planned[@]} old event dump(s): $b"; done
fi

# Encrypted event archives: the newest EVENT_ENC_KEEP, and none younger than EVENT_ENC_KEEP_DAYS, are kept.
n=0
while read -r f; do
  [ -n "$f" ] || continue; n=$((n + 1))
  [ "$n" -le "$EVENT_ENC_KEEP" ] && continue
  [ $(( (now - $(mtime "$f")) / 86400 )) -lt "$EVENT_ENC_KEEP_DAYS" ] && continue
  if $APPLY; then rm -f -- "$f" "${f%.cms}.sha256"; log "pruned old encrypted event archive $(basename "$f")"; else log "would prune encrypted event archive $(basename "$f")"; fi
done < <(ls -t "$ENC_DIR"/events/*.cms 2>/dev/null)

# ---------------------------------------------------------------- report
ev_count=0; ev_bytes=0
for d in "$SRC" "$MIRROR"; do
  while read -r s; do [ -n "$s" ] && { ev_count=$((ev_count + 1)); ev_bytes=$((ev_bytes + s)); }; done \
    < <(find "$d" -maxdepth 1 -type f -regextype posix-extended -regex ".*/(pre-deploy|pre-migration|pre-redeploy|manual)-.*\.dump" -printf '%s\n' 2>/dev/null)
done
enc_events=$(ls "$ENC_DIR"/events/*.cms 2>/dev/null | wc -l)
pending=0; [ ${#blocked[@]} -gt 0 ] && pending=${#planned[@]}
$APPLY || pending=${#planned[@]}
reason=""; [ ${#blocked[@]} -gt 0 ] && reason=$(printf '%s; ' "${blocked[@]}" | sed 's/; $//; s/"/'"'"'/g')
mkdir -p "$OUT"
printf '{"v":1,"status":"%s","mode":"%s","checked_at":"%s","event_dumps":%d,"event_bytes":%d,"nightly_dumps":%d,"encrypted_event_archives":%d,"deleted":%d,"archived":%d,"freed_bytes":%d,"pending":%d,"blocked":"%s"}\n' \
  "$status" "$($APPLY && echo apply || echo dry-run)" "$(date -u +%FT%TZ)" "$ev_count" "$ev_bytes" "$nightly_count" "$enc_events" \
  "$deleted" "$archived" "$freed" "$pending" "$reason" > "$OUT/retention.json.part" && mv "$OUT/retention.json.part" "$OUT/retention.json" && chmod 644 "$OUT/retention.json"
log "retention $status ($($APPLY && echo apply || echo dry-run)): event dumps ${ev_count} ($(( ev_bytes / 1048576 )) MB), nightly ${nightly_count}, deleted ${deleted}, pending ${pending}"
[ "$status" = ok ]
