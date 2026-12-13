#!/bin/bash
# One-time upload of the 3D avatar files (clayfaces/WebAssets) to R2 via the media worker.
# Reads the admin key from your Mac Keychain; it is never printed. Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."
KEY="$(security find-generic-password -s gfe-admin-key -w)"
BASE="https://gf-elite-media.gfelite.workers.dev/clayfaces/v1"
export KEY BASE
upload() {
  f="$1"; rel="${f#clayfaces/WebAssets/}"
  case "$f" in
    *.json) t="application/json";; *.png) t="image/png";; *.gz) t="application/gzip";; *) t="application/octet-stream";;
  esac
  code=$(curl -s -o /dev/null -w '%{http_code}' -X PUT -H "x-admin-key: $KEY" -H "Content-Type: $t" --data-binary @"$f" "$BASE/$rel")
  [ "$code" = 200 ] || { echo "FAIL $code $rel"; return 1; }
}
export -f upload
find clayfaces/WebAssets -type f | xargs -P 8 -I{} bash -c 'upload "$1"' _ {}
echo "Done. Spot check: curl -sI $BASE/manifest.json"
