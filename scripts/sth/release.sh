#!/usr/bin/env bash
set -euo pipefail

readonly tag="${1:?usage: scripts/sth/release.sh <tag>   (tag like v0.1.16-sth.1)}"
source "$(dirname "${BASH_SOURCE[0]}")/build-common.sh"

readonly archive_dir="$build_dir/archive"
readonly install_dir="$fork_home/versions/$tag"
readonly smoke_tmp="$HOME/tmp/t3-fork-smoke"
readonly archive_stem="t3-$version-$resource_key"

build() {
  cd "$source_dir"
  step "Build web client and server bundle"
  T3CODE_TELEMETRY_CHANNEL=dev heavy_if_available vp run --filter t3 build
  node scripts/apply-web-brand-assets.ts production apps/server/dist/client
  build_resource_monitor
  mkdir -p "$build_dir/resource-monitor/$resource_key"
  cp "native/resource-monitor/target/$rust_target/release/t3-resource-monitor" \
    "$build_dir/resource-monitor/$resource_key/t3-resource-monitor"
  local node_version
  node_version="$(jq -r '.engines.node' package.json)"
  step "Build single executable on Node $node_version"
  (cd apps/server && T3CODE_TELEMETRY_CHANNEL=dev heavy_if_available vp env exec --node "$node_version" vp run build:exe)
}

archive_tool_path() {
  [[ "$platform" == "linux" ]] || { printf '%s' "$PATH"; return; }
  command -v patchelf >/dev/null || fail "patchelf is missing (brew install patchelf)"
  command -v dpkg-query >/dev/null && { printf '%s' "$PATH"; return; }
  printf '%s' "$source_dir/scripts/sth/shims:$PATH"
}

archive() {
  cd "$source_dir"
  step "Assemble runtime archive"
  local tool_path
  tool_path="$(archive_tool_path)"
  PATH="$tool_path" node scripts/build-cli-archive.ts \
    --platform "$platform" --arch "$arch" --version "$version" \
    --resource-monitor-dir "$build_dir/resource-monitor" \
    --output-dir "$archive_dir"
  step "Smoke-test the archive on a throwaway home"
  mkdir -p "$smoke_tmp"
  TMPDIR="$smoke_tmp" node scripts/smoke-cli-archive.ts --archive "$(archive_path)" --expect-version "$version"
}

archive_path() { printf '%s/%s.tar.gz' "$archive_dir" "$archive_stem"; }

install_runtime() {
  step "Install into $install_dir"
  [[ ! -e "$install_dir" ]] || fail "$install_dir already exists; versions are never overwritten"
  local staging="$fork_home/versions/.$tag.partial"
  [[ ! -e "$staging" ]] || fail "$staging is left from an earlier run; delete it and rerun"
  mkdir -p "$staging"
  tar -xzf "$(archive_path)" -C "$staging"
  mv "$staging/t3-$resource_key" "$install_dir"
  rmdir "$staging"
  printf '%s' "$version" > "$install_dir/.install-complete"
  echo "installed: $("$install_dir/t3" --version)"
}

verify_install() {
  step "Verify $install_dir"
  "$install_dir/t3" --version
  "$install_dir/t3" thread send --help | grep -- '--mode' >/dev/null || fail "t3 thread send --help does not offer --mode"
  echo "t3 thread send offers --mode"
  local crew_bundle
  crew_bundle="$(grep -rl 'Other threads' "$install_dir/client/assets" | head -1)"
  [[ -n "$crew_bundle" ]] || fail "client/ has no Crew plugin code (no \"Other threads\" string)"
  echo "client/ carries the Crew plugin: \"Other threads\" in ${crew_bundle#"$install_dir/"}"
}

ensure_tag
checkout_source
checkout_crew
prepare_source
build
archive
install_runtime
verify_install
step "Done. Switch with: scripts/sth/switch.sh $tag"
