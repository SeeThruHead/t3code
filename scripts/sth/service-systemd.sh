#!/usr/bin/env bash

readonly unit="t3code.service"
readonly unit_file="$HOME/.config/systemd/user/$unit"
readonly dropin_dir="$unit_file.d"
readonly dropin="$dropin_dir/50-t3-fork.conf"

dropin_dir_holds_only_ours() {
  [[ ! -e "$dropin_dir" ]] && return 0
  [[ "$(ls -A "$dropin_dir")" == "" || "$(ls -A "$dropin_dir")" == "$(basename "$dropin")" ]]
}

check_service_unit() {
  [[ -f "$unit_file" ]] || fail "$unit_file is missing"
  grep -q "^ExecStart=$official_runtimes/.*/t3 __service-launcher" "$unit_file" \
    || fail "$unit_file no longer starts the official launcher; look before switching"
  dropin_dir_holds_only_ours || fail "$dropin_dir holds drop-ins this script did not write"
}

install_fork_service() {
  local fork_executable="$1"
  mkdir -p "$dropin_dir"
  printf '%s\n' \
    "# Written by scripts/sth/switch.sh in the T3 Code fork; scripts/sth/rollback.sh removes it." \
    "[Service]" \
    "Environment=T3CODE_LAN=true" \
    "ExecStart=" \
    "ExecStart=$fork_executable serve" > "$dropin"
  say "wrote $dropin (ExecStart=$fork_executable serve, T3CODE_LAN=true)"
}

remove_fork_service() {
  if [[ -f "$dropin" ]]; then
    rm -f "$dropin"
    say "removed $dropin"
  else
    say "no fork drop-in at $dropin"
  fi
  [[ -d "$dropin_dir" && -z "$(ls -A "$dropin_dir")" ]] && rmdir "$dropin_dir" && say "removed empty $dropin_dir"
  return 0
}

restart_service() {
  say "systemctl --user daemon-reload"
  systemctl --user daemon-reload
  say "systemctl --user restart $unit"
  timeout 120 systemctl --user restart "$unit"
}

service_is_running() { [[ "$(systemctl --user is-active "$unit")" == "active" ]]; }

main_executable() {
  local pid
  pid="$(systemctl --user show "$unit" -p MainPID --value)"
  [[ "$pid" != "0" ]] || fail "$unit has no main process"
  readlink -f "/proc/$pid/exe"
}
