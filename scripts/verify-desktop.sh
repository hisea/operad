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
