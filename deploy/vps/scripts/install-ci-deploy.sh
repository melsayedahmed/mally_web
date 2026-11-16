#!/usr/bin/env bash
# Set up (or update, or remove) the restricted login GitHub Actions uses to deploy. Run as root on the VPS:
#   install-ci-deploy.sh install <public-key-file>   user + forced command + one sudo rule + the script
#   install-ci-deploy.sh update                      re-install the script from this checkout only
#   install-ci-deploy.sh remove                      undo everything (the user, its key, the sudo rule, the script)
#
# What the deploy login can do: nothing but run /usr/local/sbin/mally-ci-deploy with "check <sha>",
# "deploy <sha>" or "status". It has no password (key only), no shell, no terminal, no forwarding, and is
# not in the docker group. sshd_config, the firewall, nginx and root's own login are not changed.
set -euo pipefail
USER_NAME=mally-deploy
DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET=/usr/local/sbin/mally-ci-deploy
SUDOERS=/etc/sudoers.d/mally-ci-deploy
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }

install_script() {
  install -o root -g root -m 0755 "$DIR/ci-deploy.sh" "$TARGET"
  echo "installed $TARGET ($(sha256sum "$TARGET" | cut -c1-16))"
}

case "${1:-}" in
  install)
    key_file=${2:?public key file}
    key=$(head -1 "$key_file")
    [[ "$key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || { echo "expected one ssh-ed25519 public key"; exit 1; }
    id "$USER_NAME" >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/$USER_NAME --shell /bin/sh "$USER_NAME"
    passwd -l "$USER_NAME" >/dev/null           # no password: the key is the only way in
    install_script
    tmp=$(mktemp)
    cat >"$tmp" <<EOF
# GitHub Actions deploys Mally: this login may run one script, nothing else (see install-ci-deploy.sh).
Defaults!$TARGET env_keep += "SSH_ORIGINAL_COMMAND"
$USER_NAME ALL=(root) NOPASSWD: $TARGET ""
EOF
    visudo -cf "$tmp" >/dev/null && install -o root -g root -m 0440 "$tmp" "$SUDOERS"; rm -f "$tmp"
    install -d -o "$USER_NAME" -g "$USER_NAME" -m 0700 /home/$USER_NAME/.ssh
    printf 'restrict,command="sudo -n %s" %s\n' "$TARGET" "$key" >/home/$USER_NAME/.ssh/authorized_keys
    chown root:"$USER_NAME" /home/$USER_NAME/.ssh/authorized_keys; chmod 0640 /home/$USER_NAME/.ssh/authorized_keys
    echo "user $USER_NAME ready: key $(ssh-keygen -lf /home/$USER_NAME/.ssh/authorized_keys | cut -d' ' -f2)"
    ;;
  update) install_script ;;
  remove)
    rm -f "$SUDOERS" "$TARGET"
    id "$USER_NAME" >/dev/null 2>&1 && userdel --remove "$USER_NAME" 2>/dev/null || true
    echo "removed $USER_NAME, its key, the sudo rule and $TARGET (logs in /var/log/mally-deploy are kept)"
    ;;
  *) sed -n '2,5p' "$0"; exit 1 ;;
esac
