#!/usr/bin/env bash
set -euo pipefail

readonly tag="${1:?usage: scripts/sth/desktop-switch.sh <tag>   (a built tag like v0.1.16-sth.5)}"
source "$(dirname "${BASH_SOURCE[0]}")/desktop-common.sh"

fork_app="$(fork_app_path "$tag")"
readonly fork_app

check_fork_app() {
  [[ -d "$fork_app" ]] || fail "$fork_app is missing; build it with scripts/sth/desktop-release.sh $tag"
  is_fork_app "$fork_app" || fail "$fork_app reports $(app_version "$fork_app"), not a fork version"
  codesign --verify --deep "$fork_app" || fail "$fork_app does not verify"
}

check_installed_app() {
  [[ -d "$installed_app" ]] || [[ -d "$official_app_backup" ]] || fail "$installed_app is missing and no official app is saved"
  [[ -d "$installed_app" ]] || return 0
  is_fork_app "$installed_app" && return 0
  [[ ! -e "$official_app_backup" ]] || fail "$installed_app is official $(app_version "$installed_app") but $official_app_backup already holds one; move one of them away"
}

move_installed_app_aside() {
  [[ -d "$installed_app" ]] || return 0
  if is_fork_app "$installed_app"; then
    say "removing the fork app $(app_version "$installed_app") from /Applications"
    rm -rf "$installed_app"
    return
  fi
  mkdir -p "$(dirname "$official_app_backup")"
  mv "$installed_app" "$official_app_backup"
  say "saved the official app $(app_version "$official_app_backup") to $official_app_backup"
}

check_fork_app
check_installed_app
version="$(app_version "$fork_app")"
readonly version
say "switching $installed_app to the fork $tag ($version)"
wait_for_idle_turns
quit_app
move_installed_app_aside
ditto "$fork_app" "$installed_app"
say "installed $fork_app"
since="$(utc_now)"
launch_app
verify_backend "$version" "$since"
say "switched. Roll back with: scripts/sth/desktop-rollback.sh"
