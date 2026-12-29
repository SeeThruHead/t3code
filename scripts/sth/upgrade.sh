#!/usr/bin/env bash
set -euo pipefail

readonly usage="usage: scripts/sth/upgrade.sh <tag> [--now]   |   scripts/sth/upgrade.sh --undo <tag>"
if [[ "${1:-}" == "--undo" ]]; then
  readonly action=undo tag="${2:?$usage}"
else
  readonly tag="${1:?$usage}"
  if [[ "${2:-}" == "--now" ]]; then readonly action=now; else readonly action=when-idle; fi
fi
source "$(dirname "${BASH_SOURCE[0]}")/service.sh"

readonly switch="$(dirname "${BASH_SOURCE[0]}")/switch.sh"
readonly userdata="$HOME/.t3/userdata"
readonly db="$userdata/statev2.sqlite"
readonly saved="$fork_home/backup/before-$tag"
readonly small_files=(settings.json keybindings.json keybindings-migrations)
readonly idle_wait_seconds=1800 settle_seconds="${SETTLE_SECONDS:-30}"

read_db() { sqlite3 -readonly -cmd '.timeout 5000' "$1" "$2"; }

working_turns() {
  read_db "$db" "select count(*) from orchestration_v2_projection_runs
    where json_extract(payload_json,'\$.status') in ('preparing','starting','running','waiting')
       or (json_extract(payload_json,'\$.status') = 'queued' and json_extract(payload_json,'\$.queueHeld') is not 1);"
}

idle() { [[ "$(working_turns)" == "0" ]]; }

wait_until_idle() {
  say "waiting until no agent is working"
  until idle && sleep 4 && idle; do
    ((SECONDS < idle_wait_seconds)) || fail "agents were still working after $((idle_wait_seconds / 60)) minutes; nothing was changed"
    sleep 2
  done
}

running_tag() {
  sed -n "s#^ExecStart=$fork_home/versions/\([^/]*\)/t3 serve\$#\1#p" "$dropin"
}

copy_db() {
  local from="$1" to="$2"
  cp --reflink=auto "$from/statev2.sqlite" "$to/"
  [[ ! -e "$from/statev2.sqlite-wal" ]] || cp --reflink=auto "$from/statev2.sqlite-wal" "$to/"
}

save_chats() {
  mkdir "$saved" || fail "$saved already exists; nothing was changed"
  chattr +C "$saved" 2>/dev/null || say "copying in full: this folder can't share blocks"
  running_tag > "$saved/tag"
  say "stopping T3"
  systemctl --user stop "$unit"
  say "saving the chats and settings to $saved"
  copy_db "$userdata" "$saved" && cp -p "${small_files[@]/#/$userdata/}" "$saved/" && return
  systemctl --user start "$unit"
  fail "could not save the chats; T3 started again on the old version"
}

descriptor() { timeout 10 curl -sf http://127.0.0.1:3773/.well-known/t3/environment; }

threads_in() { read_db "$1" "select count(*) from orchestration_v2_projection_threads;"; }

healthy() {
  local version="$1" pid before after
  descriptor | jq -e --arg version "$version" '.serverVersion == $version' >/dev/null \
    || { say "the server does not answer as $version"; return 1; }
  pid="$(systemctl --user show "$unit" -p MainPID --value)"
  sleep "$settle_seconds"
  [[ "$(systemctl --user show "$unit" -p MainPID --value)" == "$pid" ]] \
    || { say "the server restarted within $settle_seconds seconds"; return 1; }
  descriptor >/dev/null || { say "the server stopped answering"; return 1; }
  before="$(threads_in "$saved/statev2.sqlite")"
  after="$(threads_in "$db")"
  ((after >= before)) || { say "$after threads, but $before were saved"; return 1; }
  say "healthy: $version, $after threads ($before saved)"
}

switch_to() {
  local to="$1" code=0
  bash "$switch" "$to" || code=$?
  [[ "$code" == "0" || "$code" == "3" ]]
}

undo() {
  local previous aside
  previous="$(cat "$saved/tag")"
  aside="$saved/after-$(date +%Y%m%d-%H%M%S)"
  say "going back to $previous with the chats saved before $tag"
  mkdir -p "$aside/written" "$aside/restored"
  copy_db "$saved" "$aside/restored"
  systemctl --user stop "$unit"
  mv "$db"* "$aside/written/"
  mv "$aside/restored/"* "$userdata/"
  cp -p "${small_files[@]/#/$saved/}" "$userdata/"
  switch_to "$previous" || fail "$previous did not start; the chats from before are in $saved"
  healthy "$(cat "$fork_home/versions/$previous/.install-complete")" || fail "$previous is not healthy; the chats from before are in $saved"
  say "back on $previous; what $tag wrote is in $aside/written"
}

never_leave_t3_stopped() {
  service_is_running || systemctl --user start "$unit" || true
}

upgrade() {
  local version
  version="$(cat "$fork_home/versions/$tag/.install-complete")"
  [[ -n "$(running_tag)" ]] || fail "$dropin does not name the running fork version"
  [[ "$(running_tag)" != "$tag" ]] || fail "$tag is already running"
  [[ "$action" == "now" ]] || wait_until_idle
  save_chats
  if switch_to "$tag" && healthy "$version"; then
    say "$(date) upgraded to $tag. Undo with: $0 --undo $tag"
    return
  fi
  say "$tag is not healthy"
  undo
  exit 1
}

type -P sqlite3 jq curl | wc -l | grep -qx 3 || fail "sqlite3, jq and curl must be on PATH; nothing was changed"
trap never_leave_t3_stopped EXIT
if [[ "$action" == "undo" ]]; then undo; else upgrade; fi
