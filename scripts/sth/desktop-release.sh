#!/usr/bin/env bash
set -euo pipefail

readonly tag="${1:?usage: scripts/sth/desktop-release.sh <tag>   (tag like v0.1.16-sth.5)}"
source "$(dirname "${BASH_SOURCE[0]}")/build-common.sh"
source "$sth_dir/desktop-common.sh"

readonly artifact_dir="$build_dir/desktop"

[[ "$platform" == "mac" ]] || fail "the desktop app is built on macOS arm64 only"

build_bundle() {
  cd "$source_dir"
  step "Build web client, server bundle and Electron main"
  T3CODE_TELEMETRY_CHANNEL=dev heavy_if_available vp run build:desktop:bundle
}

build_app() {
  cd "$source_dir"
  step "Package $app_name with electron-builder (no update feed, unsigned)"
  rm -rf "$artifact_dir"
  (
    unset GITHUB_REPOSITORY T3CODE_DESKTOP_UPDATE_REPOSITORY CSC_LINK CSC_KEY_PASSWORD
    export T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=true T3CODE_TELEMETRY_CHANNEL=dev
    heavy_if_available node scripts/build-desktop-artifact.ts \
      --platform mac --target dir --arch "$arch" --build-version "$version" \
      --skip-build --output-dir "$artifact_dir" --verbose
  )
}

built_app() {
  local found
  found="$(find "$artifact_dir" -maxdepth 2 -name "$app_name" -type d | head -1)"
  [[ -n "$found" ]] || fail "electron-builder made no $app_name under $artifact_dir"
  printf '%s' "$found"
}

install_app() {
  local from
  from="$(built_app)"
  step "Mark, sign ad hoc and install into $(fork_app_path "$tag")"
  grep -aqF "\"$version\"" "$from/Contents/Resources/app.asar" || fail "app.asar is not stamped $version"
  printf '%s' "$version" > "$(fork_marker "$from")"
  codesign --force --deep --sign - "$from"
  [[ ! -e "$(fork_app_dir "$tag")" ]] || fail "$(fork_app_dir "$tag") already exists; versions are never overwritten"
  mkdir -p "$(fork_app_dir "$tag")"
  ditto "$from" "$(fork_app_path "$tag")"
}

verify_app() {
  local app
  app="$(fork_app_path "$tag")"
  step "Verify $app"
  codesign --verify --deep "$app"
  echo "signature verifies (ad hoc)"
  [[ "$(app_version "$app")" == "$version" ]] || fail "$app reports version $(app_version "$app"), not $version"
  echo "fork version $version, bundle id $(app_bundle_id "$app"), Info.plist version $(plist_value "$app" CFBundleShortVersionString)"
  [[ ! -e "$app/Contents/Resources/app-update.yml" ]] || fail "$app carries app-update.yml, so it would update itself"
  echo "no app-update.yml: the app has no update feed"
  grep -q 'Other threads' "$app/Contents/Resources/app.asar" || fail "app.asar has no Crew plugin code"
  echo "app.asar carries the Crew plugin"
}

ensure_tag
checkout_source
checkout_crew
prepare_source
build_bundle
build_resource_monitor
build_app
install_app
verify_app
step "Done. Switch with: scripts/sth/desktop-switch.sh $tag"
