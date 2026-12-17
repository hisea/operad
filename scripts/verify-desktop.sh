#!/usr/bin/env bash
# verify-desktop.sh: the check of the desktop app in desktop/. No app window is
# needed: install, type check and the tests.
set -euo pipefail
cd "$(dirname "$0")/../desktop"
bun install --frozen-lockfile
bunx tsc -p tsconfig.json
# The two files that import Electrobun are checked against hutch's devkit,
# which `hutch electrobun prepare` writes; without hutch they are left out.
if command -v hutch >/dev/null 2>&1 || [ -x "$HOME/.hutch/bin/hutch" ]; then
  PATH="$HOME/.hutch/bin:$PATH" hutch electrobun prepare >/dev/null
  bunx tsc -p tsconfig.shell.json
else
  echo "verify-desktop: hutch is not installed; the Electrobun entry files are not type checked"
fi
bun test

# The desktop's own Native Shell module (Rust, desktop/native/): its Rust
# tests with cargo, then its small TSX use with nsh test. Each is skipped,
# with a line saying so, on a machine without the tool.
if command -v cargo >/dev/null 2>&1; then
  (cd native && cargo test --locked)
else
  echo "verify-desktop: cargo is not installed; the native module's Rust tests are skipped"
fi
if command -v nsh >/dev/null 2>&1 && command -v cargo >/dev/null 2>&1; then
  (cd native/check && nsh check && nsh test)
else
  echo "verify-desktop: nsh or cargo is not installed; the native module's nsh tests are skipped"
fi

# The Native Shell app (desktop/app/): its type check and its views' tests,
# headless. It builds the native module, so it needs cargo as well.
if command -v nsh >/dev/null 2>&1 && command -v cargo >/dev/null 2>&1; then
  (cd app && nsh check && nsh test)
else
  echo "verify-desktop: nsh or cargo is not installed; the app's nsh check and tests are skipped"
fi
