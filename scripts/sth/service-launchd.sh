#!/usr/bin/env bash

readonly unit="com.t3tools.t3code.service"
readonly plist="$HOME/Library/LaunchAgents/$unit.plist"
readonly plist_backup="$fork_home/backup/$unit.plist.official"
readonly launchd_domain="gui/$(id -u)"
readonly launchd_job="$launchd_domain/$unit"
readonly fork_plist_marker="T3_FORK_TAG"

plist_is_ours() { grep -q "<key>$fork_plist_marker</key>" "$plist"; }

check_service_unit() {
  [[ -f "$plist" ]] || fail "$plist is missing; install the official service first (t3 service install)"
  plist_is_ours && return 0
  grep -q "<string>__service-launcher</string>" "$plist" \
    || fail "$plist no longer starts the official launcher; look before switching"
}

back_up_official_plist() {
  if [[ -f "$plist_backup" ]]; then
    say "official plist already saved at $plist_backup"
    return
  fi
  plist_is_ours && fail "$plist is a fork plist but no official backup exists"
  mkdir -p "$(dirname "$plist_backup")"
  cp -p "$plist" "$plist_backup"
  say "saved the official plist to $plist_backup"
}

fork_plist() {
  local fork_executable="$1"
  local fork_tag
  fork_tag="$(basename "$(dirname "$fork_executable")")"
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$unit</string>
  <key>ProgramArguments</key>
  <array>
    <string>$fork_executable</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/bin:/bin:/usr/sbin:/sbin:$(dirname "$fork_executable"):/opt/homebrew/bin:/usr/local/bin</string>
    <key>T3CODE_HOME</key>
    <string>$HOME/.t3</string>
    <key>T3CODE_LAN</key>
    <string>true</string>
    <key>$fork_plist_marker</key>
    <string>$fork_tag</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>$HOME</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>ExitTimeOut</key>
  <integer>90</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>$service_log</string>
  <key>StandardErrorPath</key>
  <string>$service_log</string>
</dict>
</plist>
EOF
}

install_fork_service() {
  local fork_executable="$1"
  back_up_official_plist
  fork_plist "$fork_executable" > "$plist.t3-fork-staged"
  plutil -lint -s "$plist.t3-fork-staged" || fail "the fork plist does not parse"
  mv "$plist.t3-fork-staged" "$plist"
  say "wrote $plist ($fork_executable serve, T3CODE_LAN=true)"
}

remove_fork_service() {
  [[ -f "$plist_backup" ]] || fail "no official plist saved at $plist_backup"
  cp -p "$plist_backup" "$plist"
  rm -f "$plist_backup"
  say "restored $plist from the saved official copy"
}

stop_job() {
  launchctl bootout "$launchd_job" 2>/dev/null || true
  timeout 100 bash -c 'while launchctl print "$1" >/dev/null 2>&1; do sleep 1; done' _ "$launchd_job" \
    || fail "$unit did not stop within 100s"
}

restart_service() {
  say "launchctl bootout $launchd_job"
  stop_job
  say "launchctl bootstrap $launchd_domain $plist"
  timeout 30 bash -c 'until launchctl bootstrap "$1" "$2" 2>/dev/null; do sleep 2; done' _ "$launchd_domain" "$plist" \
    || fail "launchctl bootstrap $plist kept failing"
}

job_pid() { launchctl print "$launchd_job" 2>/dev/null | awk '$1 == "pid" && $2 == "=" { print $3; exit }'; }

service_is_running() { [[ -n "$(job_pid)" ]]; }

main_executable() {
  local pid
  pid="$(job_pid)"
  [[ -n "$pid" ]] || fail "$unit has no running process"
  readlink -f "$(ps -o comm= -p "$pid")"
}
