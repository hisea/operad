#!/usr/bin/env bash
# Build libtailscale's static archives for this Native Shell iOS module at the
# pinned commit:
#   - libtailscale_ios_sim_arm64.a  (iOS Simulator, arm64)
#   - libtailscale_ios.a            (iOS device, arm64)
#
#   bash scripts/build-libtailscale.sh [ios-sim-arm64|ios-arm64]...
#
# With no target, both archives are built. The archives are large (~25 MB each)
# and are not committed: they are cached once per machine and commit under
# $NSH_TAILNET_CACHE (default ~/Library/Caches/nsh-tailnet)/libtailscale-ios/
# and symlinked into this package's vendor/.
#
# Set NSH_TAILNET_FORCE=1 to rebuild archives already in the cache.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
package_dir="$(cd "$script_dir/.." && pwd)"

# The pinned libtailscale commit.
commit="6e39932dde8ba75d13a79281cb0792d78e74e79f"
source_url="https://github.com/tailscale/libtailscale.git"
cache_root="${NSH_TAILNET_CACHE:-$HOME/Library/Caches/nsh-tailnet}"
cache="$cache_root/libtailscale-ios/$commit"
vendor="$package_dir/vendor"
supported=(ios-sim-arm64 ios-arm64)

usage() {
  echo "usage: build-libtailscale.sh [ios-sim-arm64|ios-arm64]..." >&2
  echo "       with no target, it builds both simulator and device arm64 archives" >&2
  exit 2
}

targets=("$@")
if [ ${#targets[@]} -eq 0 ]; then targets=(ios-sim-arm64 ios-arm64); fi
for target in "${targets[@]}"; do
  case " ${supported[*]} " in
    *" $target "*) ;;
    *) usage ;;
  esac
done

archive_for() {
  case "$1" in
    ios-sim-arm64) echo "libtailscale_ios_sim_arm64.a" ;;
    ios-arm64) echo "libtailscale_ios.a" ;;
  esac
}

sdk_for() {
  case "$1" in
    ios-sim-arm64) echo "iphonesimulator" ;;
    ios-arm64) echo "iphoneos" ;;
  esac
}

link_archives() {
  mkdir -p "$vendor"
  for target in "${targets[@]}"; do
    local archive
    archive=$(archive_for "$target")
    rm -f "$vendor/$archive"
    ln -s "$cache/$archive" "$vendor/$archive"
    echo "build-libtailscale: linked vendor/$archive -> $cache/$archive"
  done
  if [ -f "$cache/build.json" ]; then
    rm -f "$vendor/build.json"
    ln -s "$cache/build.json" "$vendor/build.json"
  fi
}

missing=()
for target in "${targets[@]}"; do
  archive=$(archive_for "$target")
  if [ -n "${NSH_TAILNET_FORCE:-}" ] || [ ! -s "$cache/$archive" ] || [ ! -f "$cache/$archive.done" ]; then
    missing+=("$target")
  fi
done

if [ ${#missing[@]} -eq 0 ]; then
  link_archives
  exit 0
fi

for program in git go make xcrun; do
  if ! command -v "$program" >/dev/null 2>&1; then
    echo "build-libtailscale: $program is needed" >&2
    exit 1
  fi
done

for target in "${missing[@]}"; do
  sdk=$(sdk_for "$target")
  if ! xcrun --sdk "$sdk" --show-sdk-path >/dev/null 2>&1; then
    echo "build-libtailscale: Xcode SDK '$sdk' is needed" >&2
    exit 1
  fi
done

mkdir -p "$cache"
temporary=$(mktemp -d "$cache/build.XXXXXX")
trap 'rm -rf "$temporary"' EXIT

echo "build-libtailscale: fetching libtailscale $commit"
git init --quiet "$temporary/source"
git -C "$temporary/source" remote add origin "$source_url"
git -C "$temporary/source" fetch --quiet --depth 1 origin "$commit"
git -C "$temporary/source" checkout --quiet FETCH_HEAD
# tsnet's user log is separate from Logf; send both to logfd (or discard when -1).
git -C "$temporary/source" apply --quiet "$script_dir/libtailscale-userlog.patch"
go_version=$(go version | awk '{print $3}')

for target in "${missing[@]}"; do
  archive=$(archive_for "$target")
  echo "build-libtailscale: building $archive"
  (
    cd "$temporary/source"
    make "$archive"
  ) >&2
  if [ ! -s "$temporary/source/$archive" ]; then
    echo "build-libtailscale: make $archive produced no output" >&2
    exit 1
  fi
  mv "$temporary/source/$archive" "$cache/$archive.tmp"
  mv "$cache/$archive.tmp" "$cache/$archive"
  touch "$cache/$archive.done"
done

file_bytes() {
  if stat -f%z "$1" >/dev/null 2>&1; then
    stat -f%z "$1"
  else
    stat -c%s "$1"
  fi
}

sim_bytes=0
device_bytes=0
if [ -f "$cache/libtailscale_ios_sim_arm64.a" ]; then
  sim_bytes=$(file_bytes "$cache/libtailscale_ios_sim_arm64.a")
fi
if [ -f "$cache/libtailscale_ios.a" ]; then
  device_bytes=$(file_bytes "$cache/libtailscale_ios.a")
fi

cat >"$cache/build.json" <<JSON
{
  "commit": "$commit",
  "go": "$go_version",
  "source": "$source_url",
  "patches": ["libtailscale-userlog.patch"],
  "simulatorArm64": {
    "archive": "libtailscale_ios_sim_arm64.a",
    "bytes": $sim_bytes
  },
  "deviceArm64": {
    "archive": "libtailscale_ios.a",
    "bytes": $device_bytes
  }
}
JSON

link_archives
echo "build-libtailscale: done (sim: $sim_bytes bytes, device: $device_bytes bytes)"
