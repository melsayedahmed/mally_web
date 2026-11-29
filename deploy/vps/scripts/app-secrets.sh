#!/usr/bin/env bash
# The application's encryption keys on the VPS (security audit 2026-11-29, items 4 and 7). Prints NO secret.
#
#   bash scripts/app-secrets.sh status     # present / missing, a non-secret fingerprint, file modes
#   bash scripts/app-secrets.sh generate   # create ONLY the missing ones, then escrow them
#   bash scripts/app-secrets.sh escrow     # encrypted copy of the current keys for the off-server pull
#
# Keys (generated with openssl rand, 256 bits each; an existing value is never replaced):
#   app.env  SECURITY_LOG_SECRET     pseudonyms in the security log (HMAC key)
#   app.env  MFA_ENCRYPTION_KEY      two-step verification secrets (AES-256-GCM key, 64 hex)
#   .env     MIGRATION_DB_USER       mally_owner (the migrations-only owner login)
#   .env     MIGRATION_DB_PASSWORD   its password (resettable by the superuser; not escrowed)
#
# Escrow: SECURITY_LOG_SECRET and MFA_ENCRYPTION_KEY are encrypted (CMS, AES-256-GCM, RSA recipient) with the
# PUBLIC backup certificate already used for the backups (/etc/mally/backup-recipient.pem), straight from memory
# into $ENC_DIR/keys: no plaintext copy is written on this server, and this server cannot decrypt it. The
# Windows pull (windows/pull-backups.ps1) copies the folder, test-decrypts it with the private key that exists
# only there, checks the format and SHA-256, and deletes the plaintext again.
#
# Never prints a value, never writes one to a log, never passes one on a command line (the environment of the
# openssl process is the only place it travels). Rotation is a separate, deliberate step (README, "Keys").
set -euo pipefail
set +x
umask 077
cd "$(dirname "$0")/.."
APP_ENV=${APP_ENV:-app.env}
DOT_ENV=${DOT_ENV:-.env}
ENC_DIR=${ENC_DIR:-/var/backups/mally/encrypted}
CERT=${CERT:-/etc/mally/backup-recipient.pem}
LEGACY_LOG_KEY='pfm-security-log' # lib/security-log.ts LEGACY_SECURITY_LOG_KEY
KEYS_DIR="$ENC_DIR/keys"

die() { echo "app-secrets: $*" >&2; exit 1; }
# The value of NAME in FILE (last assignment wins, like docker compose), without printing it.
value_of() { [ -f "$2" ] || return 0; sed -n "s/^$1=//p" "$2" | tail -1 | tr -d '\r'; }
fingerprint() { # non-secret: the same ids the API records (security_events.hash_key / the secret-box key id)
  case "$1" in
    SECURITY_LOG_SECRET) printf 'mally-security-log-key:%s' "$2" | sha256sum | cut -c1-8 | sed 's/^/k/' ;;
    MFA_ENCRYPTION_KEY) printf 'mally-secret-box:%s' "$2" | sha256sum | cut -c1-8 ;;
    *) echo '-' ;;
  esac
}
valid() {
  case "$1" in
    SECURITY_LOG_SECRET) [ "${#2}" -ge 32 ] && [ "$2" != "$LEGACY_LOG_KEY" ] ;;
    MFA_ENCRYPTION_KEY) [[ "$2" =~ ^[0-9a-fA-F]{64}$ ]] ;;
    MIGRATION_DB_USER) [ "$2" = mally_owner ] ;;
    MIGRATION_DB_PASSWORD) [ "${#2}" -ge 32 ] ;;
  esac
}
file_of() { case "$1" in SECURITY_LOG_SECRET | MFA_ENCRYPTION_KEY) echo "$APP_ENV" ;; *) echo "$DOT_ENV" ;; esac; }
NAMES=(SECURITY_LOG_SECRET MFA_ENCRYPTION_KEY MIGRATION_DB_USER MIGRATION_DB_PASSWORD)

mode_check() {
  local f=$1 m
  [ -f "$f" ] || return 0
  m=$(stat -c %a "$f")
  case "$m" in 600 | 400) ;; *) echo "WARNING: $f is mode $m (expected 600): chmod 600 $f" >&2 ;; esac
}

status() {
  local bad=0 n v f
  for n in "${NAMES[@]}"; do
    f=$(file_of "$n"); v=$(value_of "$n" "$f")
    if [ -z "$v" ]; then printf '%-22s %-8s missing\n' "$n" "$f"; bad=1
    elif ! valid "$n" "$v"; then printf '%-22s %-8s INVALID (length %s)\n' "$n" "$f" "${#v}"; bad=1
    else printf '%-22s %-8s ok  %s\n' "$n" "$f" "$(fingerprint "$n" "$v")"; fi
  done
  mode_check "$APP_ENV"; mode_check "$DOT_ENV"
  if ls "$KEYS_DIR"/*.cms >/dev/null 2>&1; then echo "escrow: $(ls "$KEYS_DIR"/*.cms | wc -l) encrypted copies in $KEYS_DIR (newest $(basename "$(ls -t "$KEYS_DIR"/*.cms | head -1)"))"
  else echo "escrow: none yet in $KEYS_DIR"; bad=1; fi
  return $bad
}

generate() {
  local n v f created=0
  [ -f "$APP_ENV" ] || die "$APP_ENV not found (run from the deploy/vps checkout)"
  [ -f "$DOT_ENV" ] || die "$DOT_ENV not found"
  # Every existing value is checked BEFORE anything is written: an invalid one stops the run with both files unchanged.
  for n in "${NAMES[@]}"; do
    f=$(file_of "$n"); v=$(value_of "$n" "$f")
    [ -z "$v" ] || valid "$n" "$v" || die "$n in $f is set but invalid: fix it by hand (it is never replaced automatically; nothing was written)"
  done
  for n in "${NAMES[@]}"; do
    f=$(file_of "$n"); v=$(value_of "$n" "$f")
    if [ -n "$v" ]; then
      echo "$n: already set, kept ($(fingerprint "$n" "$v"))"
      continue
    fi
    case "$n" in MIGRATION_DB_USER) v=mally_owner ;; *) v=$(openssl rand -hex 32) ;; esac
    [ -n "$v" ] || die "openssl rand failed"
    # A file that does not end in a newline would glue the new line onto its last one.
    [ -s "$f" ] && [ "$(tail -c1 "$f" | od -An -c | tr -d ' ')" != '\n' ] && printf '\n' >> "$f"
    printf '%s=%s\n' "$n" "$v" >> "$f"
    [ "$(value_of "$n" "$f")" = "$v" ] || die "$n was not written to $f"
    echo "$n: created in $f ($(fingerprint "$n" "$v"))"
    created=1
  done
  unset v
  mode_check "$APP_ENV"; mode_check "$DOT_ENV"
  escrow
  [ "$created" = 1 ] && echo "New keys take effect when the app container is recreated (deploy step 4); nothing was restarted."
  return 0
}

escrow() {
  local log mfa sum name
  [ -s "$CERT" ] || die "backup recipient certificate missing: $CERT"
  log=$(value_of SECURITY_LOG_SECRET "$APP_ENV"); mfa=$(value_of MFA_ENCRYPTION_KEY "$APP_ENV")
  valid SECURITY_LOG_SECRET "$log" || die "SECURITY_LOG_SECRET missing or invalid in $APP_ENV"
  valid MFA_ENCRYPTION_KEY "$mfa" || die "MFA_ENCRYPTION_KEY missing or invalid in $APP_ENV"
  mkdir -p "$KEYS_DIR"; chmod 700 "$KEYS_DIR"
  # The plaintext (two lines) only ever exists in this process and the pipe to openssl.
  sum=$(printf 'SECURITY_LOG_SECRET=%s\nMFA_ENCRYPTION_KEY=%s\n' "$log" "$mfa" | sha256sum | cut -d' ' -f1)
  if grep -qs "^$sum " "$KEYS_DIR"/*.sha256; then echo "escrow: these keys are already escrowed"; return 0; fi
  name="app-keys-$(date -u +%Y%m%dT%H%M%SZ)-log$(fingerprint SECURITY_LOG_SECRET "$log")-mfa$(fingerprint MFA_ENCRYPTION_KEY "$mfa")"
  printf 'SECURITY_LOG_SECRET=%s\nMFA_ENCRYPTION_KEY=%s\n' "$log" "$mfa" |
    openssl cms -encrypt -binary -aes-256-gcm -recip "$CERT" -outform DER -out "$KEYS_DIR/$name.cms.part" ||
    die "openssl cms failed"
  unset log mfa
  openssl cms -cmsout -print -inform DER -in "$KEYS_DIR/$name.cms.part" >/dev/null || die "CMS parse failed"
  mv "$KEYS_DIR/$name.cms.part" "$KEYS_DIR/$name.cms"
  echo "$sum  $name.env" > "$KEYS_DIR/$name.sha256"
  echo "escrow: $KEYS_DIR/$name.cms (pulled and test-decrypted by windows/pull-backups.ps1)"
}

case "${1:-status}" in
  status) status ;;
  generate) generate ;;
  escrow) escrow ;;
  *) die "usage: $0 status|generate|escrow" ;;
esac
