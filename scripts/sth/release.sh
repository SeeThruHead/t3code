#!/usr/bin/env bash
set -euo pipefail

readonly usage="usage: scripts/sth/release.sh <tag>   (tag like v0.1.16-sth.1)"
readonly tag="${1:?$usage}"
readonly repo_url="git@github.com:SeeThruHead/t3code.git"
readonly crew_url="git@github.com:SeeThruHead/t3code-crew.git"
readonly node_version="26.14.0"
readonly fork_home="$HOME/.local/share/t3-fork"
readonly build_dir="$fork_home/build/$tag"
readonly source_dir="$build_dir/src"
readonly archive_dir="$build_dir/archive"
readonly install_dir="$fork_home/versions/$tag"
readonly smoke_tmp="$HOME/tmp/t3-fork-smoke"
sth_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly sth_dir
checkout_dir="$(git -C "$sth_dir" rev-parse --show-toplevel)"
readonly checkout_dir

export PATH="$HOME/.local/share/vite-plus/bin:$PATH"

step() { printf '\n==> %s\n' "$*"; }
fail() { printf 'release: %s\n' "$*" >&2; exit 1; }
heavy_if_available() { if command -v heavy >/dev/null; then heavy "$@"; else "$@"; fi; }

[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+-sth\.[0-9]+$ ]] || fail "tag must look like v0.1.15-sth.1"
version="$(printf '%s' "${tag#v}" | sed 's/-sth\./+sth./')"
readonly version

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) readonly platform=linux arch=x64 rust_target=x86_64-unknown-linux-gnu resource_key=linux-x64 ;;
  Darwin-arm64) readonly platform=mac arch=arm64 rust_target=aarch64-apple-darwin resource_key=darwin-arm64 ;;
  *) fail "no build recipe for $(uname -s) $(uname -m)" ;;
esac
readonly archive_stem="t3-$version-$resource_key"

ensure_tag() {
  step "Tag $tag"
  if git -C "$checkout_dir" ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null; then
    echo "origin already has $tag"
    return
  fi
  timeout 60 git -C "$checkout_dir" fetch origin main
  git -C "$checkout_dir" tag -a "$tag" -m "T3 Code fork $tag" origin/main
  timeout 60 git -C "$checkout_dir" push origin "refs/tags/$tag"
  echo "tagged origin/main ($(git -C "$checkout_dir" rev-parse --short "$tag^{commit}")) as $tag and pushed it"
}

checkout_source() {
  step "Source at $tag in $source_dir"
  if [[ -d "$source_dir" ]]; then
    local expected actual
    expected="$(git -C "$checkout_dir" rev-parse "$tag^{commit}")"
    actual="$(git -C "$source_dir" rev-parse HEAD)"
    [[ "$expected" == "$actual" ]] || fail "$source_dir is at $actual, not $tag; delete $build_dir and rerun"
    echo "reusing the existing checkout"
    return
  fi
  mkdir -p "$build_dir"
  timeout 600 git clone --quiet --depth 1 --branch "$tag" "$repo_url" "$source_dir"
}

checkout_crew() {
  local crew_dir="$source_dir/apps/web/plugins/crew"
  local crew_ref
  crew_ref="$(tr -d '[:space:]' < "$source_dir/scripts/sth/crew.ref")"
  step "Crew plugin at $crew_ref"
  if [[ ! -d "$crew_dir" ]]; then
    timeout 120 git clone --quiet "$crew_url" "$crew_dir"
  fi
  git -C "$crew_dir" checkout --quiet --detach "$crew_ref"
  echo "crew at $(git -C "$crew_dir" rev-parse HEAD)"
}

build() {
  cd "$source_dir"
  step "T3 Connect public config from scripts/sth/connect.env"
  set -a
  source scripts/sth/connect.env
  set +a
  step "Install dependencies"
  timeout 900 vp i
  step "Stamp version $version"
  node scripts/update-release-package-versions.ts "$version"
  step "Build web client and server bundle"
  T3CODE_TELEMETRY_CHANNEL=dev heavy_if_available vp run --filter t3 build
  node scripts/apply-web-brand-assets.ts production apps/server/dist/client
  step "Build resource monitor"
  heavy_if_available cargo build --locked --release \
    --manifest-path native/resource-monitor/Cargo.toml --target "$rust_target"
  mkdir -p "$build_dir/resource-monitor/$resource_key"
  cp "native/resource-monitor/target/$rust_target/release/t3-resource-monitor" \
    "$build_dir/resource-monitor/$resource_key/t3-resource-monitor"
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
  mv "$staging/$archive_stem" "$install_dir"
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
build
archive
install_runtime
verify_install
step "Done. Switch with: scripts/sth/switch.sh $tag"
