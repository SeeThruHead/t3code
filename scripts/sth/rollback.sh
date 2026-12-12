#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/service.sh"

official_version="$(official_active_version)"
readonly official_version
readonly official_t3="$official_runtimes/$official_version/t3"

official_wrapper() {
  if [[ -f "$wrapper_backup" ]]; then
    cat "$wrapper_backup"
    return
  fi
  cat <<EOF
#!/bin/sh
exec '$official_t3' "\$@"
EOF
}

remove_dropin() {
  if [[ -f "$dropin" ]]; then
    rm -f "$dropin"
    say "removed $dropin"
  else
    say "no fork drop-in at $dropin"
  fi
  [[ -d "$dropin_dir" && -z "$(ls -A "$dropin_dir")" ]] && rmdir "$dropin_dir" && say "removed empty $dropin_dir"
  return 0
}

restore_wrapper() {
  local source_note="the saved copy $wrapper_backup"
  [[ -f "$wrapper_backup" ]] || source_note="a fresh wrapper (no saved copy found)"
  replace_wrapper "$(official_wrapper)"$'\n'
  say "restored $wrapper from $source_note"
}

[[ -x "$official_t3" ]] || fail "official runtime $official_t3 is missing; nothing to roll back to"
say "rolling $unit and $wrapper back to the official runtime $official_version"
remove_dropin
restore_wrapper
offset="$(log_size)"
readonly offset
restart_service
verify_service "$offset" "$official_t3" "$official_version"
report_activity_publishing "$offset" 180 || say "check T3 Connect if agent activity should be publishing"
say "rolled back to the official $official_version runtime"
