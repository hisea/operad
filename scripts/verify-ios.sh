#!/usr/bin/env bash
# verify-ios.sh: build the iPhone app and run its unit tests on the iOS
# Simulator, without signing: no team, no certificate, no profile. The build
# carries only the simulator's ad-hoc signature ("Sign to Run Locally"),
# because the simulator's Keychain refuses an app without one (-34018) and
# the pairing tests store the token there.
#
#   bash scripts/verify-ios.sh
#
# On a machine without Xcode it says it skipped and exits 0, so the server's
# checks (scripts/verify.sh) still run there.
#
# The project is generated from ios/project.yml with XcodeGen. The check never
# builds TailscaleKit or fetches anything: a person runs
# `bash ios/scripts/build-tailscalekit.sh` once per machine (it needs git, Go
# and a network), and the check links that cached build into ios/Vendor/. With
# no cached build it says so and skips with exit 0, as it does without Xcode.
#
# Simulators are shared by every checkout on the machine, and two test runs on
# one device kill each other. A run takes the lock
# ~/Library/Caches/operad-ios/locks/slot-1 (the old operad-ios gate's first
# slot, so the two never run on it at once) and runs on the device
# OPERAD_IOS_DEVICE (default "operad-slot-1" when it exists, else
# "iPhone 17"), which it shuts down afterwards unless it was already booted.
set -euo pipefail
cd "$(dirname "$0")/../ios"

if ! command -v xcodebuild >/dev/null 2>&1 || ! xcodebuild -version >/dev/null 2>&1; then
  echo "verify-ios: skipped: Xcode is not installed on this machine"
  exit 0
fi
if ! command -v xcodegen >/dev/null 2>&1; then
  echo "verify-ios: xcodegen is needed (brew install xcodegen)" >&2
  exit 1
fi

cache="${OPERAD_IOS_CACHE:-$HOME/Library/Caches/operad-ios}"
# The pinned commit is the build script's; the cached framework is built from it.
commit=$(sed -n 's/^commit="\([0-9a-f]*\)"$/\1/p' scripts/build-tailscalekit.sh)
built="$cache/tailscalekit/$commit/TailscaleKit.xcframework"
if [ -z "$commit" ] || [ ! -f "$built/Info.plist" ] || [ ! -f "$cache/tailscalekit/$commit/done" ]; then
  echo "verify-ios: skipped: TailscaleKit is not built on this machine; run bash ios/scripts/build-tailscalekit.sh once"
  exit 0
fi
rm -rf Vendor/TailscaleKit.xcframework
ln -s "$built" Vendor/TailscaleKit.xcframework
xcodegen generate --quiet

lock="$cache/locks/slot-1"
mkdir -p "$cache/locks"
alive() { [ -n "$1" ] && ps -p "$1" >/dev/null 2>&1; }
until mkdir "$lock" 2>/dev/null; do
  holder=$(cat "$lock/pid" 2>/dev/null || true)
  if [ -n "$holder" ] && ! alive "$holder"; then
    echo "verify-ios: removing the lock of pid $holder, which has ended"
    rm -rf "$lock"
    continue
  fi
  echo "verify-ios: waiting for the simulator lock held by pid ${holder:-?}"
  # Wait for the holder to end: there is no event to wait on across processes.
  while [ -d "$lock" ] && { [ -z "$holder" ] || alive "$holder"; }; do
    sleep 2
    [ -n "$holder" ] || holder=$(cat "$lock/pid" 2>/dev/null || true)
  done
done
echo $$ >"$lock/pid"

device_udid() {
  xcrun simctl list devices available -j | python3 -c 'import json, sys
name = sys.argv[1]
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if "iOS" not in runtime:
        continue
    for device in devices:
        if device["name"] == name:
            print(device["udid"], device["state"])
            raise SystemExit' "$1"
}

device="${OPERAD_IOS_DEVICE:-}"
if [ -z "$device" ]; then
  if [ -n "$(device_udid operad-slot-1)" ]; then device="operad-slot-1"; else device="iPhone 17"; fi
fi
read -r udid state < <(device_udid "$device" || true) || true
if [ -z "${udid:-}" ]; then
  rm -rf "$lock"
  echo "verify-ios: no available iOS simulator named \"$device\"; set OPERAD_IOS_DEVICE" >&2
  exit 1
fi

cleanup() {
  if [ "${state:-}" != "Booted" ]; then xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; fi
  rm -rf "$lock"
}
trap cleanup EXIT

log="build.noindex/verify-ios.log"
mkdir -p build.noindex
echo "verify-ios: building and testing on $device ($udid); the whole log is ios/$log"
status=0
xcodebuild test \
  -project Operad.xcodeproj \
  -scheme Operad \
  -destination "platform=iOS Simulator,id=$udid" \
  -derivedDataPath build.noindex/DerivedData \
  -parallel-testing-enabled NO \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
  >"$log" 2>&1 || status=$?
grep -E "error:|Test Case .* failed|Executed [0-9]+ tests|\*\* .* \*\*" "$log" | sort -u || true
if [ "$status" -ne 0 ]; then
  echo "verify-ios: failed" >&2
  exit "$status"
fi
echo "verify-ios: passed"
