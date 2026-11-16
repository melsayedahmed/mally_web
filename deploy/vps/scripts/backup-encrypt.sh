#!/usr/bin/env bash
# Host job (systemd: mally-backup-encrypt.timer, daily after the nightly dump). Encrypts the newest
# verified dump for the off-server copy and keeps daily / weekly / monthly encrypted generations.
#
#   Encryption: CMS AuthEnvelopedData, AES-256-GCM, key wrapped with RSA-4096 (openssl cms).
#   Only the PUBLIC certificate is on this server (/etc/mally/backup-recipient.pem). The private
#   key lives on the owner's Windows machine only, so this server cannot read its own encrypted backups.
#   Windows pulls ENC_DIR (deploy/vps/windows/pull-backups.ps1) and test-decrypts every file.
#
# Never deletes a generation unless a newer verified one exists in the same set. Prints no secrets.
set -euo pipefail
umask 077
SRC=${SRC:-/opt/mally/deploy/vps/backups}
ENC_DIR=${ENC_DIR:-/var/backups/mally/encrypted}
CERT=${CERT:-/etc/mally/backup-recipient.pem}
KEEP_DAILY=${KEEP_DAILY:-14}
KEEP_WEEKLY=${KEEP_WEEKLY:-8}
KEEP_MONTHLY=${KEEP_MONTHLY:-12}
STATUS=$ENC_DIR/.status
log() { echo "$(date -u +%FT%TZ) $*"; }
fail() { log "ENCRYPT FAILED: $*" >&2; printf 'failed %s %s\n' "$(date -u +%FT%TZ)" "$*" > "$STATUS"; exit 1; }

mkdir -p "$ENC_DIR"/{daily,weekly,monthly}
chmod 700 "$ENC_DIR" "$ENC_DIR"/{daily,weekly,monthly}
[ -s "$CERT" ] || fail "recipient certificate missing"

src=$(ls -t "$SRC"/mally-*.dump 2>/dev/null | head -1 || true)
[ -n "$src" ] || fail "no dump in $SRC"
age_h=$(( ($(date +%s) - $(stat -c %Y "$src")) / 3600 ))
[ "$age_h" -le 26 ] || fail "newest dump is ${age_h}h old"
name=$(basename "$src" .dump)
out="$ENC_DIR/daily/$name.dump.cms"
if [ -s "$out" ]; then log "already encrypted: $name"; else
  # The dump must be a readable archive before it is encrypted.
  docker run --rm --network none -v "$SRC:/b:ro" postgres:18 pg_restore --list "/b/$(basename "$src")" > /dev/null || fail "pg_restore --list $name"
  sha=$(sha256sum "$src" | cut -d' ' -f1)
  openssl cms -encrypt -binary -aes-256-gcm -recip "$CERT" -in "$src" -outform DER -out "$out.part" || fail "openssl cms $name"
  # Structure check (cannot decrypt here, by design): parse the CMS envelope.
  openssl cms -cmsout -print -inform DER -in "$out.part" > /dev/null || fail "CMS parse $name"
  mv "$out.part" "$out"
  echo "$sha  $name.dump" > "$ENC_DIR/daily/$name.dump.sha256"
  log "encrypted: $name ($(du -h "$out" | cut -f1)), plaintext sha256 recorded"
fi

# Weekly (Sunday's) and monthly (the 1st's, or the first of the month seen) generations are hard links.
day=$(date -u +%d); dow=$(date -u +%u); month=$(date -u +%Y%m)
if [ "$dow" = 7 ] || ! ls "$ENC_DIR"/weekly/*.cms >/dev/null 2>&1; then
  ln -f "$out" "$ENC_DIR/weekly/$name.dump.cms"; ln -f "$ENC_DIR/daily/$name.dump.sha256" "$ENC_DIR/weekly/$name.dump.sha256"
fi
if [ "$day" = 01 ] || ! ls "$ENC_DIR"/monthly/mally-"$month"*.cms >/dev/null 2>&1; then
  ln -f "$out" "$ENC_DIR/monthly/$name.dump.cms"; ln -f "$ENC_DIR/daily/$name.dump.sha256" "$ENC_DIR/monthly/$name.dump.sha256"
fi

prune() { # keep the newest $2 generations in $1 (each is .cms + .sha256)
  ls -t "$1"/*.cms 2>/dev/null | tail -n +"$(( $2 + 1 ))" | while read -r f; do rm -f "$f" "${f%.cms}.sha256"; log "pruned $(basename "$f")"; done
}
prune "$ENC_DIR/daily" "$KEEP_DAILY"; prune "$ENC_DIR/weekly" "$KEEP_WEEKLY"; prune "$ENC_DIR/monthly" "$KEEP_MONTHLY"
printf 'ok %s %s\n' "$(date -u +%FT%TZ)" "$name" > "$STATUS"
log "sets: daily $(ls "$ENC_DIR"/daily/*.cms | wc -l), weekly $(ls "$ENC_DIR"/weekly/*.cms | wc -l), monthly $(ls "$ENC_DIR"/monthly/*.cms | wc -l)"
