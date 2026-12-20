#!/usr/bin/env bash
# verify.sh: the check before a change is done or merged. It runs the checks
# of the parts the change touches (scripts/check.ts); set OPERAD_CHECK_ALL=1
# to run all of them whatever changed.
#
#   bash scripts/verify.sh           all of it
#   bash scripts/verify.sh server    install, type check, lint (what needs no nsh),
#                                    the server suite (without the tests that need a Mac)
#   bash scripts/verify.sh apps      install, lint of the nsh folders, desktop,
#                                    phone and the server tests that need a Mac;
#                                    a missing nsh or cargo fails
#
# Each part prints what it ran, what it skipped, and what it leaves to the
# other part. The server part may run on a worker node; the apps part runs on
# the Mac.
set -euo pipefail
cd "$(dirname "$0")/.."
exec bun scripts/check.ts "$@"
