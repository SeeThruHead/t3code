#!/usr/bin/env bash

readonly unit="t3code.service"
readonly unit_file="$HOME/.config/systemd/user/$unit"
readonly dropin_dir="$unit_file.d"
readonly dropin="$dropin_dir/50-t3-fork.conf"
readonly wrapper="$HOME/.local/bin/t3"
readonly fork_home="$HOME/.local/share/t3-fork"
readonly wrapper_backup="$fork_home/backup/t3.wrapper.official"
readonly service_log="$HOME/.t3/userdata/logs/boot-service.log"
readonly official_runtimes="$HOME/.t3/runtime/versions"
readonly service_state="$HOME/.t3/runtime/service-state.json"
readonly fork_marker="# t3-fork wrapper"

say() { printf '%s: %s\n' "$(basename "$0")" "$*"; }
fail() { printf '%s: FAILED: %s\n' "$(basename "$0")" "$*" >&2; exit 1; }

log_size() { stat -c %s "$service_log"; }

log_since() { tail -c +"$(($1 + 1))" "$service_log"; }

wait_for_log() {
  local offset="$1" pattern="$2" seconds="$3"
  timeout "$seconds" bash -c \
    'until tail -c +"$(($1 + 1))" "$2" | grep -q -- "$3"; do sleep 2; done' \
    _ "$offset" "$service_log" "$pattern"
}

official_active_version() { jq -r '.activeVersion' "$service_state"; }

replace_wrapper() {
  local content="$1"
  local staged="$wrapper.t3-fork-staged"
  printf '%s' "$content" > "$staged"
  chmod 755 "$staged"
  mv "$staged" "$wrapper"
}

restart_service() {
  say "systemctl --user daemon-reload"
  systemctl --user daemon-reload
  say "systemctl --user restart $unit"
  timeout 120 systemctl --user restart "$unit"
}

main_executable() {
  local pid
  pid="$(systemctl --user show "$unit" -p MainPID --value)"
  [[ "$pid" != "0" ]] || fail "$unit has no main process"
  readlink -f "/proc/$pid/exe"
}

verify_service() {
  local offset="$1" expected_executable="$2" expected_version="$3"
  say "waiting for the server to log that it is listening"
  wait_for_log "$offset" "Listening on" 120 || fail "no 'Listening on' in $service_log within 120s"
  say "server log: $(log_since "$offset" | grep -- 'Listening on' | tail -1)"
  [[ "$(systemctl --user is-active "$unit")" == "active" ]] || fail "$unit is not active"
  say "$unit is active"
  local executable
  executable="$(main_executable)"
  [[ "$executable" == "$(readlink -f "$expected_executable")" ]] \
    || fail "$unit runs $executable, expected $expected_executable"
  say "$unit main process runs $executable"
  local reported
  reported="$(timeout 30 "$wrapper" --version)"
  [[ "$reported" == *"$expected_version"* ]] || fail "t3 --version said '$reported', expected $expected_version"
  say "t3 --version: $reported"
}

report_activity_publishing() {
  local offset="$1" seconds="$2"
  if wait_for_log "$offset" "agent activity publishing enabled" "$seconds"; then
    say "agent activity: $(log_since "$offset" | grep -- 'agent activity publishing enabled' | tail -1)"
    return 0
  fi
  local latest
  latest="$(log_since "$offset" | grep -- 'agent activity publishing' | tail -1)"
  say "agent activity publishing is not enabled after ${seconds}s; latest: ${latest:-no agent activity line yet}"
  return 1
}
