#!/usr/bin/env bash
# verify.sh: the check before a change is done or merged. It runs the checks
# of the parts the change touches (scripts/check.ts); set OPERAD_CHECK_ALL=1
# to run all of them whatever changed.
set -euo pipefail
cd "$(dirname "$0")/.."
exec bun scripts/check.ts
