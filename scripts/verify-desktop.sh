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

# The desktop's two Native Shell modules (Rust, desktop/native/nsh-*): each
# crate's Rust tests with cargo, then its small TSX use with nsh test. Each is
# skipped, with a line saying so, on a machine without the tool.
for module in nsh-mermaid nsh-keychain; do
  if command -v cargo >/dev/null 2>&1; then
    (cd "native/$module" && cargo test --locked)
  else
    echo "verify-desktop: cargo is not installed; $module's Rust tests are skipped"
  fi
  if command -v nsh >/dev/null 2>&1 && command -v cargo >/dev/null 2>&1; then
    (cd "native/$module/check" && nsh check && nsh test)
  else
    echo "verify-desktop: nsh or cargo is not installed; $module's nsh tests are skipped"
  fi
done

# The Native Shell app (desktop/app/): its type check and its views' tests,
# headless. It builds the native modules, so it needs cargo as well.
if command -v nsh >/dev/null 2>&1 && command -v cargo >/dev/null 2>&1; then
  (cd app && nsh check && nsh test)
  # The chat page alone, on a fake of the generated client.
  (cd chat-check && nsh check && nsh test)
else
  echo "verify-desktop: nsh or cargo is not installed; the app's nsh check and tests are skipped"
fi

# Which `operad` the app runs, found for real: a PATH of a relative folder,
# the current folder, an empty entry and then an absolute folder, each with an
# `operad` of its own; only the absolute folder's may run. nsh is called by its
# full path, as this PATH does not have it.
if command -v nsh >/dev/null 2>&1; then
  nsh_bin="$(command -v nsh)"
  (
    cd operad-path-check
    "$nsh_bin" check
    PATH="rel:.::$PWD/abs:/usr/bin:/bin" "$nsh_bin" test --filter "absolute folders only"
    PATH="rel:.::/usr/bin:/bin" "$nsh_bin" test --filter "finds no operad"
  )
else
  echo "verify-desktop: nsh is not installed; the check of the PATH operad is found on is skipped"
fi
