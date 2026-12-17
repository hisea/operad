#!/usr/bin/env bash
# Build TailscaleKit (libtailscale's Swift package) as an xcframework for iOS
# device and simulator, from the pinned libtailscale commit, and link it at
# ios/Vendor/TailscaleKit.xcframework.
#
#   bash ios/scripts/build-tailscalekit.sh
#
# Copied from the old operad-ios app's script. The framework is large and is
# not committed: it is built once per machine and commit into
# $OPERAD_IOS_CACHE (default ~/Library/Caches/operad-ios), and each checkout
# links to it, so a new worktree does not build it again. ios/Vendor/build.json
# records the commit, the Go version and the sizes.
#
# Set OPERAD_TAILSCALEKIT_FORCE=1 to rebuild a framework that is already built
# at this commit.
set -euo pipefail
cd "$(dirname "$0")/.."

# The libtailscale commit this app was checked against: the same one the old
# operad's scripts/build-libtailscale.sh builds, so the phone and the server run
# the same node.
commit="6e39932dde8ba75d13a79281cb0792d78e74e79f"
source_url="https://github.com/tailscale/libtailscale.git"
cache="${OPERAD_IOS_CACHE:-$HOME/Library/Caches/operad-ios}/tailscalekit/$commit"
built="$cache/TailscaleKit.xcframework"
link="$PWD/Vendor/TailscaleKit.xcframework"
build_json="$PWD/Vendor/build.json"

link_framework() {
  mkdir -p "$PWD/Vendor"
  rm -rf "$link"
  ln -s "$built" "$link"
  echo "build-tailscalekit: linked $link -> $built"
}

if [ -z "${OPERAD_TAILSCALEKIT_FORCE:-}" ] && [ -f "$built/Info.plist" ] && [ -f "$cache/done" ]; then
  link_framework
  exit 0
fi

for program in git go xcodebuild xcrun python3 lipo; do
  if ! command -v "$program" >/dev/null 2>&1; then
    echo "build-tailscalekit: $program is needed" >&2
    exit 1
  fi
done

mkdir -p "$cache"
temporary=$(mktemp -d "$cache/build.XXXXXX")
trap 'rm -rf "$temporary"' EXIT

echo "build-tailscalekit: fetching libtailscale $commit"
git init --quiet "$temporary/source"
git -C "$temporary/source" remote add origin "$source_url"
git -C "$temporary/source" fetch --quiet --depth 1 origin "$commit"
git -C "$temporary/source" checkout --quiet FETCH_HEAD

source="$temporary/source"
go_version=$(go version | awk '{print $3}')
deployment="${IPHONEOS_DEPLOYMENT_TARGET:-17.0}"

# The C archives the Swift framework links are built by libtailscale's own
# Makefile. They are static, so the device archive carries no simulator slice.
echo "build-tailscalekit: building libtailscale_ios.a (arm64 device)"
(cd "$source" && make c-archive-ios >&2)
echo "build-tailscalekit: building libtailscale_ios_sim.a (arm64 and x86_64 simulator)"
(cd "$source" && make c-archive-ios-sim >&2)

derived="$temporary/DerivedData"
build_framework() {
  local scheme="$1" destination="$2" product="$3"
  echo "build-tailscalekit: building $scheme"
  xcodebuild build \
    -project "$source/swift/TailscaleKit.xcodeproj" \
    -scheme "$scheme" \
    -derivedDataPath "$derived" \
    -configuration Release \
    -destination "$destination" \
    IPHONEOS_DEPLOYMENT_TARGET="$deployment" \
    CODE_SIGNING_ALLOWED=NO \
    -quiet >&2
  if [ ! -d "$derived/Build/Products/$product/TailscaleKit.framework" ]; then
    echo "build-tailscalekit: $scheme built no TailscaleKit.framework in $product" >&2
    exit 1
  fi
}

build_framework "TailscaleKit (iOS)" 'generic/platform=iOS' Release-iphoneos
build_framework "TailscaleKit (Simulator)" 'generic/platform=iOS Simulator' Release-iphonesimulator

output="$temporary/TailscaleKit.xcframework"
xcodebuild -create-xcframework \
  -framework "$derived/Build/Products/Release-iphoneos/TailscaleKit.framework" \
  -framework "$derived/Build/Products/Release-iphonesimulator/TailscaleKit.framework" \
  -output "$output" >&2

# The size the app grows by is the framework's total bytes: every slice is
# embedded for the platform it is built for, not all of them at once.
xcframework_bytes=$(du -sk "$output" | awk '{print $1 * 1024}')
device_framework="$output/ios-arm64/TailscaleKit.framework"
sim_framework="$output/ios-arm64_x86_64-simulator/TailscaleKit.framework"
device_bytes=$(stat -f%z "$device_framework/TailscaleKit")
simulator_bytes=$(stat -f%z "$sim_framework/TailscaleKit")
device_archs=$(lipo -archs "$device_framework/TailscaleKit")
simulator_archs=$(lipo -archs "$sim_framework/TailscaleKit")

cat >"$temporary/build.json" <<JSON
{
  "commit": "$commit",
  "go": "$go_version",
  "source": "$source_url",
  "xcframework": "TailscaleKit.xcframework",
  "deploymentTarget": "$deployment",
  "device": {
    "slice": "ios-arm64",
    "archs": "$device_archs",
    "bytes": $device_bytes
  },
  "simulator": {
    "slice": "ios-arm64_x86_64-simulator",
    "archs": "$simulator_archs",
    "bytes": $simulator_bytes
  },
  "xcframeworkBytes": $xcframework_bytes
}
JSON

rm -rf "$built"
mv "$output" "$built"
cp "$temporary/build.json" "$cache/build.json"
touch "$cache/done"

# A fresh build's sizes differ by a few bytes from the last one even at the
# same commit; keep the committed record when everything but the sizes is the
# same, so a build does not leave the checkout changed for nothing.
if [ -f "$build_json" ] && python3 - "$build_json" "$cache/build.json" <<'PY'
import json, sys
old = json.load(open(sys.argv[1]))
new = json.load(open(sys.argv[2]))
keys = ["commit", "go", "source", "xcframework", "deploymentTarget"]
same = all(old.get(key) == new.get(key) for key in keys)
for platform in ("device", "simulator"):
    for key in ("slice", "archs"):
        same = same and old.get(platform, {}).get(key) == new.get(platform, {}).get(key)
sys.exit(0 if same else 1)
PY
then
  echo "build-tailscalekit: Vendor/build.json is unchanged at $commit"
else
  cp "$cache/build.json" "$build_json"
fi

link_framework
echo "build-tailscalekit: device $device_bytes bytes ($device_archs), simulator $simulator_bytes bytes ($simulator_archs)"
