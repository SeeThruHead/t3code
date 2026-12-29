#!/usr/bin/env bash

readonly app_name="T3 Code (Beta).app"
readonly installed_app="/Applications/$app_name"
readonly app_process_prefix="$installed_app/Contents/"
readonly official_app_backup="$HOME/.local/share/t3-fork/backup/$app_name"
readonly t3_userdata="$HOME/.t3/userdata"
readonly server_runtime="$t3_userdata/server-runtime.json"
readonly state_db="$t3_userdata/statev2.sqlite"

say() { printf '%s: %s\n' "$(basename "$0" .sh)" "$*"; }
fail() { printf '%s: %s\n' "$(basename "$0" .sh)" "$*" >&2; exit 1; }

fork_app_dir() { printf '%s/desktop/%s' "$HOME/.local/share/t3-fork" "$1"; }
fork_app_path() { printf '%s/%s' "$(fork_app_dir "$1")" "$app_name"; }

fork_marker() { printf '%s/Contents/Resources/t3-fork-version' "$1"; }
plist_value() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null; }
app_bundle_id() { plist_value "$1" CFBundleIdentifier; }
is_fork_app() { [[ -f "$(fork_marker "$1")" ]]; }

app_version() {
  if is_fork_app "$1"; then
    cat "$(fork_marker "$1")"
    return
  fi
  plist_value "$1" CFBundleShortVersionString
}

running_turns() {
  sqlite3 -readonly "$state_db" \
    "select count(*) from orchestration_v2_projection_runs where json_extract(payload_json,'\$.status') in ('running','starting','waiting');"
}

wait_for_idle_turns() {
  local deadline=$((SECONDS + ${1:-900}))
  local count
  count="$(running_turns)"
  while [[ "$count" != "0" ]]; do
    (( SECONDS < deadline )) || fail "$count turn(s) still running; try again when they finish"
    say "$count turn(s) running; waiting for them to finish"
    sleep 15
    count="$(running_turns)"
  done
  say "no turn is running"
}

app_pids() { ps -axo pid=,command= | grep -F "$app_process_prefix" | grep -v grep | awk '{print $1}'; }
app_is_running() { [[ -n "$(app_pids)" ]]; }

wait_for_app_exit() {
  local deadline=$((SECONDS + $1))
  while app_is_running; do
    (( SECONDS < deadline )) || return 1
    sleep 1
  done
}

quit_app() {
  app_is_running || { say "the app is not running"; return; }
  say "quitting $app_name"
  timeout 20 osascript -e 'quit app "T3 Code (Beta)"' >/dev/null 2>&1 || true
  wait_for_app_exit 45 && { say "the app quit"; return; }
  say "the app did not quit; sending TERM"
  app_pids | xargs kill -TERM 2>/dev/null || true
  wait_for_app_exit 20 || fail "the app is still running after TERM"
  say "the app quit"
}

launch_app() {
  say "launching $installed_app"
  open "$installed_app"
}

runtime_field() { plutil -extract "$1" raw -o - "$server_runtime" 2>/dev/null; }

backend_started_by() {
  local pid="$1"
  ps -o command= -p "$pid" 2>/dev/null | grep -qF "$app_process_prefix"
}

verify_backend() {
  local expected_version="$1" since="$2"
  local deadline=$((SECONDS + 180))
  while (( SECONDS < deadline )); do
    local started pid server_version
    started="$(runtime_field startedAt || true)"
    pid="$(runtime_field pid || true)"
    server_version="$(runtime_field serverVersion || true)"
    if [[ -n "$started" && "$started" > "$since" && -n "$pid" ]] && backend_started_by "$pid"; then
      [[ "$server_version" == "$expected_version" ]] || fail "the backend reports $server_version, not $expected_version"
      say "the backend (pid $pid, $(runtime_field origin)) reports $server_version"
      return
    fi
    sleep 2
  done
  fail "the app's backend did not write a new $server_runtime within three minutes"
}

utc_now() { date -u +%Y-%m-%dT%H:%M:%S.000Z; }
