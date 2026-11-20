#!/usr/bin/env bash
# Screenshot the running app with headless Chromium (software GL), for checks without touching the real screen.
#   scripts/shot.sh OUT.png [URL] [WxH] [WAIT_MS]
set -euo pipefail
out="${1:?usage: shot.sh OUT.png [URL] [WxH] [WAIT_MS]}"
url="${2:-http://127.0.0.1:8180/}"
size="${3:-1920,1080}"
wait="${4:-12000}"
prof=$(mktemp -d)
trap 'rm -rf "$prof"' EXIT
chromium --headless=new --no-sandbox --user-data-dir="$prof" --hide-scrollbars --window-size="$size" \
  --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist \
  --virtual-time-budget="$wait" --run-all-compositor-stages-before-draw \
  --screenshot="$out" "$url" 2>/dev/null
ls -la "$out"
