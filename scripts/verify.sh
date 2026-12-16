#!/usr/bin/env bash
# verify.sh: the full check before a change is done or merged.
set -euo pipefail
cd "$(dirname "$0")/.."
bun install --frozen-lockfile
bunx tsc -b
bun test --timeout 30000
