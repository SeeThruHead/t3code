#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/desktop-common.sh"

check_backup() {
  [[ -d "$official_app_backup" ]] || fail "no official app is saved at $official_app_backup"
  is_fork_app "$official_app_backup" && fail "$official_app_backup is a fork app, not the official one"
  [[ ! -d "$installed_app" ]] || is_fork_app "$installed_app" || fail "$installed_app is already the official app $(app_version "$installed_app")"
}

check_backup
version="$(app_version "$official_app_backup")"
readonly version
say "rolling $installed_app back to the official $version"
wait_for_idle_turns
quit_app
[[ ! -d "$installed_app" ]] || rm -rf "$installed_app"
mv "$official_app_backup" "$installed_app"
say "restored the official app"
since="$(utc_now)"
launch_app
verify_backend "$version" "$since"
say "rolled back"
