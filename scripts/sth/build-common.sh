#!/usr/bin/env bash

readonly repo_url="git@github.com:SeeThruHead/t3code.git"
readonly crew_url="git@github.com:SeeThruHead/t3code-crew.git"
readonly node_version="26.14.0"
readonly fork_home="$HOME/.local/share/t3-fork"
readonly build_dir="$fork_home/build/$tag"
readonly source_dir="$build_dir/src"
sth_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly sth_dir
checkout_dir="$(git -C "$sth_dir" rev-parse --show-toplevel)"
readonly checkout_dir

export PATH="$HOME/.local/share/vite-plus/bin:$PATH"

step() { printf '\n==> %s\n' "$*"; }
fail() { printf '%s: %s\n' "$(basename "$0" .sh)" "$*" >&2; exit 1; }
heavy_if_available() { if command -v heavy >/dev/null; then heavy "$@"; else "$@"; fi; }

[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+-sth\.[0-9]+$ ]] || fail "tag must look like v0.1.15-sth.1"
version="$(printf '%s' "${tag#v}" | sed 's/-sth\./+sth./')"
readonly version

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) readonly platform=linux arch=x64 rust_target=x86_64-unknown-linux-gnu resource_key=linux-x64 ;;
  Darwin-arm64) readonly platform=mac arch=arm64 rust_target=aarch64-apple-darwin resource_key=darwin-arm64 ;;
  *) fail "no build recipe for $(uname -s) $(uname -m)" ;;
esac

if [[ "$platform" == "mac" ]]; then
  export CARGO_PROFILE_RELEASE_STRIP=false CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=false
fi

ensure_tag() {
  step "Tag $tag"
  if git -C "$checkout_dir" ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null; then
    echo "origin already has $tag"
    return
  fi
  timeout 60 git -C "$checkout_dir" fetch origin +refs/heads/main:refs/remotes/origin/main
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

prepare_source() {
  cd "$source_dir"
  step "T3 Connect public config from scripts/sth/connect.env"
  set -a
  source scripts/sth/connect.env
  set +a
  step "Install dependencies"
  timeout 900 vp i
  step "Stamp version $version"
  node scripts/update-release-package-versions.ts "$version"
}

build_resource_monitor() {
  cd "$source_dir"
  step "Build resource monitor"
  heavy_if_available cargo build --locked --release \
    --manifest-path native/resource-monitor/Cargo.toml --target "$rust_target"
}
