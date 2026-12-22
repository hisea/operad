#!/usr/bin/env bash
# verify-ios-nsh.sh: verify the Native Shell iOS tailnet module and probe app
# without signing or using any provisioning profile.
#
#   bash scripts/verify-ios-nsh.sh
#
# Runs:
#   1. Rust unit tests for ios/native/nsh-tailnet, for desktop/native/nsh-appicon, the app's icon, and for
#      ios/native/nsh-qr, the pairing page's camera
#      (`cargo test --locked`, and `cargo check --target aarch64-apple-ios-sim` for nsh-qr's iOS code when
#      that target is installed). The parser of a scanned code is desktop/src/logic/pairlink.ts, whose
#      `bun:test` runs with the desktop's.
#   2. Type check and headless test for ios/tailnet-probe (`nsh check`, `nsh test headless.test.tsx`),
#      for ios/app, the phone app (`nsh check`, `nsh test headless.test.tsx`, `nsh test connection.test.tsx`, `nsh test task.test.tsx`, `nsh test pages.test.tsx`, `nsh test scheduled.test.tsx`, `nsh test topics.test.tsx`, `nsh test scanner.test.tsx`, `nsh test tailnet.test.tsx`,
#      `nsh test botchat.test.tsx`, `nsh test botmenu.test.tsx`, `nsh test taskchip.test.tsx`, `nsh test wiki.test.tsx`, `nsh test navbar.test.tsx`, `nsh test appicon.test.tsx`),
#      and for ios/native/nsh-tailnet/check (`nsh check`, `nsh test App.test.tsx`).
#   3. Simulator tests, one at a time under the simulator lock: desktop/native/nsh-keychain's real keychain
#      (`cargo test --target aarch64-apple-ios-sim`, when that target is installed), ios/app
#      (`nsh test simulator.test.tsx --target ios`) when Xcode is there, and
#      ios/tailnet-probe (`nsh test probe.test.tsx --target ios`) when
#      libtailscale_ios_sim_arm64.a is present too. With OPERAD_PACKAGE_TEST=1, ios/app is also packaged for the
#      simulator with scripts/ios-nsh.ts and scripts/test/ios-packaged.test.ts looks for its four icons.
#
# Set OPERAD_IOS_NSH_PACKAGE=1 to also build the unsigned device .app
# (`nsh package --target ios`), which needs libtailscale_ios.a.
#
# With --require-tools (the apps part of scripts/verify.sh) a missing cargo or
# nsh fails the check instead of skipping it.
set -euo pipefail
cd "$(dirname "$0")/.."

require_tools=0
if [ "${1:-}" = "--require-tools" ]; then require_tools=1; fi

# The apps' icon files; a change to the phone alone does not run the desktop's tests.
echo "verify-ios-nsh: checking the app icons"
(cd desktop && bun test test/logic/appicons.test.ts)

if ! command -v cargo >/dev/null 2>&1; then
  echo "verify-ios-nsh: skipped: cargo is not installed on this machine"
  if [ "$require_tools" = 1 ]; then exit 1; fi
  exit 0
fi

echo "verify-ios-nsh: running nsh-tailnet Rust unit tests"
(cd ios/native/nsh-tailnet && cargo test --locked)

echo "verify-ios-nsh: running nsh-qr Rust unit tests"
(cd ios/native/nsh-qr && cargo test --locked)
if rustup target list --installed 2>/dev/null | grep -qx aarch64-apple-ios-sim; then
  (cd ios/native/nsh-qr && cargo check --locked --target aarch64-apple-ios-sim)
fi

echo "verify-ios-nsh: running nsh-appicon Rust unit tests"
(cd desktop/native/nsh-appicon && cargo test --locked)
if rustup target list --installed 2>/dev/null | grep -qx aarch64-apple-ios-sim; then
  (cd desktop/native/nsh-appicon && cargo check --locked --target aarch64-apple-ios-sim)
fi

if ! command -v nsh >/dev/null 2>&1; then
  echo "verify-ios-nsh: skipped: nsh is not installed on this machine"
  if [ "$require_tools" = 1 ]; then exit 1; fi
  exit 0
fi

echo "verify-ios-nsh: running nsh check and headless test on ios/tailnet-probe"
(cd ios/tailnet-probe && nsh check && nsh test headless.test.tsx)

echo "verify-ios-nsh: running nsh check and headless test on ios/app"
(cd ios/app && nsh check && nsh test headless.test.tsx && nsh test connection.test.tsx && nsh test task.test.tsx && nsh test pages.test.tsx && nsh test scheduled.test.tsx && nsh test topics.test.tsx && nsh test scanner.test.tsx && nsh test tailnet.test.tsx && nsh test botchat.test.tsx && nsh test botmenu.test.tsx && nsh test taskchip.test.tsx && nsh test wiki.test.tsx && nsh test navbar.test.tsx && nsh test appicon.test.tsx)

echo "verify-ios-nsh: running nsh check and headless test on ios/native/nsh-tailnet/check"
(cd ios/native/nsh-tailnet/check && nsh check && nsh test App.test.tsx)

if ! command -v xcrun >/dev/null 2>&1 || ! xcrun --sdk iphonesimulator --show-sdk-path >/dev/null 2>&1; then
  echo "verify-ios-nsh: skipped simulator test: Xcode iOS Simulator SDK is not installed"
  exit 0
fi

# Simulators are shared by every checkout on the machine, and two test runs on one
# device kill each other: a run takes this lock (the old operad-ios gate's first
# slot, so two phone checks never use one simulator at once).
cache="${OPERAD_IOS_CACHE:-$HOME/Library/Caches/operad-ios}"
lock="$cache/locks/slot-1"
mkdir -p "$cache/locks"
alive() { [ -n "$1" ] && ps -p "$1" >/dev/null 2>&1; }
until mkdir "$lock" 2>/dev/null; do
  holder=$(cat "$lock/pid" 2>/dev/null || true)
  if [ -n "$holder" ] && ! alive "$holder"; then
    echo "verify-ios-nsh: removing stale simulator lock of pid $holder"
    rm -rf "$lock"
    continue
  fi
  echo "verify-ios-nsh: waiting for simulator lock held by pid ${holder:-?}"
  while [ -d "$lock" ] && { [ -z "$holder" ] || alive "$holder"; }; do
    sleep 2
    [ -n "$holder" ] || holder=$(cat "$lock/pid" 2>/dev/null || true)
  done
done
echo $$ >"$lock/pid"
trap 'rm -rf "$lock"' EXIT

# nsh generates each app's Rust workspace (<app>/.nsh/rust) when the headless test
# above runs, and its lock can take nsh-dev 0.10.1 while nsh-core is pinned lower.
# Hold nsh-dev at the nsh-core version the repository pins.
nsh_version=$(sed -n 's/^nsh-core = "\([^"]*\)".*/\1/p' ios/native/nsh-tailnet/Cargo.toml | head -n 1)
if [ -z "$nsh_version" ]; then
  echo "verify-ios-nsh: no nsh-core version in ios/native/nsh-tailnet/Cargo.toml" >&2
  exit 1
fi
echo "verify-ios-nsh: holding nsh-dev at $nsh_version"
(cd ios/app/.nsh/rust && cargo update -p nsh-dev --precise "$nsh_version")

# The app's test names its own file: without a name the simulator's test would write
# to the Mac's login keychain. It uses a stand-in server and removes what it wrote.
echo "verify-ios-nsh: running simulator test (nsh test simulator.test.tsx --target ios)"
if [ -n "${OPERAD_IOS_DEVICE:-}" ]; then
  (cd ios/app && nsh test simulator.test.tsx --target ios --device "$OPERAD_IOS_DEVICE")
else
  (cd ios/app && nsh test simulator.test.tsx --target ios)
fi

# The app as it is packaged, with its alternate icons added before nsh signs it (scripts/ios-nsh.ts). A packaging test
# belongs to the release (owner, 2026-12-22); scripts/ios-nsh.ts checks the icons of every package it makes.
if [ "${OPERAD_PACKAGE_TEST:-}" = "1" ]; then
  echo "verify-ios-nsh: packaging ios/app for the simulator and checking its icons"
  (cd ios/app && bun ../../scripts/ios-nsh.ts package --target ios-simulator)
  bun test ./scripts/test/ios-packaged.test.ts
else
  echo "verify-ios-nsh: the packaging test is off: set OPERAD_PACKAGE_TEST=1 to run it"
fi

# The keychain module against a simulator's real keychain (./desktop/native/nsh-keychain): the test binary is
# started in the simulator, and carries the entitlement the keychain asks for in a section of its own, as a
# simulator build does. Without a booted simulator it boots the newest iPhone and shuts it down again.
if rustup target list --installed 2>/dev/null | grep -qx aarch64-apple-ios-sim; then
  devices=$(xcrun simctl list devices available)
  if [ -n "${OPERAD_IOS_DEVICE:-}" ]; then
    line=$(grep -F -e "    $OPERAD_IOS_DEVICE (" -e "($OPERAD_IOS_DEVICE)" <<<"$devices" | tail -n 1 || true)
  else
    line=$(grep -E '^    iPhone .*\(Booted\)' <<<"$devices" | head -n 1 || true)
    [ -n "$line" ] || line=$(grep -E '^    iPhone ' <<<"$devices" | tail -n 1 || true)
  fi
  udid=$(sed -nE 's/.*\(([0-9A-F-]{36})\).*/\1/p' <<<"$line")
  if [ -z "$udid" ]; then
    echo "verify-ios-nsh: no iOS simulator for the keychain's test" >&2
    exit 1
  fi
  if ! grep -qF '(Booted)' <<<"$line"; then
    xcrun simctl boot "$udid"
    xcrun simctl bootstatus "$udid" >/dev/null
    trap 'xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; rm -rf "$lock"' EXIT
  fi
  echo "verify-ios-nsh: running nsh-keychain's test on the simulator"
  entitlements="$PWD/desktop/native/nsh-keychain/tests/simulator.entitlements"
  (cd desktop/native/nsh-keychain &&
    CARGO_TARGET_AARCH64_APPLE_IOS_SIM_RUNNER="xcrun simctl spawn $udid" \
      RUSTFLAGS="-C link-arg=-Wl,-sectcreate,__TEXT,__entitlements,$entitlements" \
      cargo test --locked --target aarch64-apple-ios-sim --lib simulator)
else
  echo "verify-ios-nsh: skipped the keychain's simulator test: the aarch64-apple-ios-sim target is not installed"
fi

if [ ! -s ios/native/nsh-tailnet/vendor/libtailscale_ios_sim_arm64.a ]; then
  echo "verify-ios-nsh: skipped the probe's simulator test: run bash scripts/build-libtailscale-ios.sh first"
else
  (cd ios/tailnet-probe/.nsh/rust && cargo update -p nsh-dev --precise "$nsh_version")
  echo "verify-ios-nsh: running simulator test (nsh test probe.test.tsx --target ios)"
  if [ -n "${OPERAD_IOS_DEVICE:-}" ]; then
    (cd ios/tailnet-probe && nsh test probe.test.tsx --target ios --device "$OPERAD_IOS_DEVICE")
  else
    (cd ios/tailnet-probe && nsh test probe.test.tsx --target ios)
  fi
fi

if [ "${OPERAD_IOS_NSH_PACKAGE:-0}" = "1" ]; then
  if [ ! -s ios/native/nsh-tailnet/vendor/libtailscale_ios.a ]; then
    echo "verify-ios-nsh: libtailscale_ios.a missing; run bash scripts/build-libtailscale-ios.sh first" >&2
    exit 1
  fi
  echo "verify-ios-nsh: building unsigned device app (nsh package --target ios)"
  (cd ios/tailnet-probe && nsh package --target ios)
fi

echo "verify-ios-nsh: passed"
