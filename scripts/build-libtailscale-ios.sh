#!/usr/bin/env bash
# Build libtailscale's static archives for ios/native/nsh-tailnet through the
# package's own script, keeping operad's cache folder and force switch.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export NSH_TAILNET_CACHE="${OPERAD_IOS_CACHE:-$HOME/Library/Caches/operad-ios}"
if [ -n "${OPERAD_LIBTAILSCALE_IOS_FORCE:-}" ]; then
  export NSH_TAILNET_FORCE=1
fi
exec bash "$root/ios/native/nsh-tailnet/scripts/build-libtailscale.sh" "$@"
