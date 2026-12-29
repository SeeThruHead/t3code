#!/usr/bin/env bash
set -euo pipefail

readonly tag="${1:?usage: scripts/sth/switch.sh <tag>   (an installed tag like v0.1.16-sth.1)}"
source "$(dirname "${BASH_SOURCE[0]}")/service.sh"

readonly install_dir="$fork_home/versions/$tag"
readonly fork_t3="$install_dir/t3"

check_install() {
  [[ -x "$fork_t3" && -f "$install_dir/.install-complete" ]] || fail "$install_dir is not a complete install"
  check_service_unit
}

back_up_official_wrapper() {
  if [[ -f "$wrapper_backup" ]]; then
    say "official wrapper already saved at $wrapper_backup"
    return
  fi
  grep -q "$fork_marker" "$wrapper" && fail "$wrapper is a fork wrapper but no official backup exists"
  mkdir -p "$(dirname "$wrapper_backup")"
  cp -p "$wrapper" "$wrapper_backup"
  say "saved the official wrapper to $wrapper_backup"
}

fork_wrapper() {
  cat <<EOF
#!/bin/sh
$fork_marker ($tag). The official one is saved at $wrapper_backup.
refuse() {
  echo "t3 \$*: disabled while this machine runs the T3 Code fork ($tag)." >&2
  echo "Run scripts/sth/rollback.sh in ~/code/t3code to go back to the official runtime first." >&2
  exit 1
}
case "\$1" in
  update|up|uninstall) refuse "\$@" ;;
  service) case "\$2" in install|uninstall) refuse "\$@" ;; esac ;;
esac
exec '$fork_t3' "\$@"
EOF
}

write_wrapper() {
  replace_wrapper "$(fork_wrapper)"$'\n'
  say "pointed $wrapper at $fork_t3 (t3 update, up, uninstall and service install/uninstall are refused)"
}

check_install
version="$(cat "$install_dir/.install-complete")"
readonly version
say "switching $unit and $wrapper to the fork $tag ($version)"
back_up_official_wrapper
install_fork_service "$fork_t3"
write_wrapper
offset="$(log_size)"
restart_service
verify_service "$offset" "$fork_t3" "$version"
report_activity_publishing "$offset" 180 || {
  say "the fork is running, but agent activity publishing did not report enabled; check T3 Connect"
  exit 3
}
say "switched. Roll back with: scripts/sth/rollback.sh"
