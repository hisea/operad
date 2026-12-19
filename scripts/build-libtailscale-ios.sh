#!/usr/bin/env bash
# Build libtailscale's static archives for the Native Shell iOS module
# (ios/native/nsh-tailnet) at the pinned libtailscale commit:
#   - libtailscale_ios_sim_arm64.a  (iOS Simulator, arm64)
#   - libtailscale_ios.a            (iOS device, arm64)
#
#   bash scripts/build-libtailscale-ios.sh [ios-sim-arm64|ios-arm64]...
#
# With no target, both archives are built. The archives are large (~25 MB each)
# and are not committed: they are cached once per machine and commit under
# $OPERAD_IOS_CACHE (default ~/Library/Caches/operad-ios/libtailscale-ios/) and
# symlinked into ios/native/nsh-tailnet/vendor/.
#
# Set OPERAD_LIBTAILSCALE_IOS_FORCE=1 to rebuild archives already in the cache.
set -euo pipefail
cd "$(dirname "$0")/.."

# The pinned libtailscale commit (same as scripts/build-libtailscale.sh and ios/Vendor/build.json).
commit="6e39932dde8ba75d13a79281cb0792d78e74e79f"
source_url="https://github.com/tailscale/libtailscale.git"
cache="${OPERAD_IOS_CACHE:-$HOME/Library/Caches/operad-ios}/libtailscale-ios/$commit"
vendor="$PWD/ios/native/nsh-tailnet/vendor"
supported=(ios-sim-arm64 ios-arm64)

usage() {
  echo "usage: build-libtailscale-ios.sh [ios-sim-arm64|ios-arm64]..." >&2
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
    echo "build-libtailscale-ios: linked ios/native/nsh-tailnet/vendor/$archive -> $cache/$archive"
  done
  if [ -f "$cache/build.json" ]; then
    rm -f "$vendor/build.json"
    ln -s "$cache/build.json" "$vendor/build.json"
  fi
}

missing=()
for target in "${targets[@]}"; do
  archive=$(archive_for "$target")
  if [ -n "${OPERAD_LIBTAILSCALE_IOS_FORCE:-}" ] || [ ! -s "$cache/$archive" ] || [ ! -f "$cache/$archive.done" ]; then
    missing+=("$target")
  fi
done

if [ ${#missing[@]} -eq 0 ]; then
  link_archives
  exit 0
fi

for program in git go make xcrun; do
  if ! command -v "$program" >/dev/null 2>&1; then
    echo "build-libtailscale-ios: $program is needed" >&2
    exit 1
  fi
done

for target in "${missing[@]}"; do
  sdk=$(sdk_for "$target")
  if ! xcrun --sdk "$sdk" --show-sdk-path >/dev/null 2>&1; then
    echo "build-libtailscale-ios: Xcode SDK '$sdk' is needed" >&2
    exit 1
  fi
done

mkdir -p "$cache"
temporary=$(mktemp -d "$cache/build.XXXXXX")
trap 'rm -rf "$temporary"' EXIT

echo "build-libtailscale-ios: fetching libtailscale $commit"
git init --quiet "$temporary/source"
git -C "$temporary/source" remote add origin "$source_url"
git -C "$temporary/source" fetch --quiet --depth 1 origin "$commit"
git -C "$temporary/source" checkout --quiet FETCH_HEAD
# tsnet's user log is separate from Logf; send both to logfd (or discard when -1).
git -C "$temporary/source" apply --quiet "$PWD/scripts/libtailscale-userlog.patch"
go_version=$(go version | awk '{print $3}')

for target in "${missing[@]}"; do
  archive=$(archive_for "$target")
  echo "build-libtailscale-ios: building $archive"
  (
    cd "$temporary/source"
    make "$archive"
  ) >&2
  if [ ! -s "$temporary/source/$archive" ]; then
    echo "build-libtailscale-ios: make $archive produced no output" >&2
    exit 1
  fi
  mv "$temporary/source/$archive" "$cache/$archive.tmp"
  mv "$cache/$archive.tmp" "$cache/$archive"
  touch "$cache/$archive.done"
done

sim_bytes=0
device_bytes=0
if [ -f "$cache/libtailscale_ios_sim_arm64.a" ]; then
  sim_bytes=$(stat -f%z "$cache/libtailscale_ios_sim_arm64.a")
fi
if [ -f "$cache/libtailscale_ios.a" ]; then
  device_bytes=$(stat -f%z "$cache/libtailscale_ios.a")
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
echo "build-libtailscale-ios: done (sim: $sim_bytes bytes, device: $device_bytes bytes)"
