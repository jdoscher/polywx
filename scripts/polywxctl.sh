#!/usr/bin/env bash
# Control a running polywx display through its state (applied within 2 s).
#   polywxctl.sh location NAME            switch location (doesn't stick: polywx always starts on the first one)
#   polywxctl.sh radar|air|space|aprs|quakes|fires on|off
#   polywxctl.sh zoom 0-3                 0 = the whole 280 km square
#   polywxctl.sh tags auto|all|off        labels on aircraft, spacecraft and APRS stations
#   polywxctl.sh theme color|green|amber|white|blue
#   polywxctl.sh gif                      save a GIF of the radar loop into the gifs folder
#   polywxctl.sh shuffle                  rearrange the layout now (burn-in guard; also every 15 min)
#   polywxctl.sh state | status           print the saved state / what the display reports it shows
#   polywxctl.sh locations                list locations in toggle order
set -euo pipefail
URL="${POLYWX_URL:-http://127.0.0.1:${POLYWX_PORT:-8180}}"
post() { curl -fsS -X POST -H 'Content-Type: application/json' --data "$1" "$URL/state" >/dev/null && echo "ok: $1"; }
onoff() { case "$1" in on|true|1) echo true;; off|false|0) echo false;; *) echo "use on|off" >&2; exit 2;; esac; }
cmd="${1:-}"
case "$cmd" in
  location) post "{\"location\":\"${2:?name}\"}" ;;
  radar|air|space|aprs|quakes|fires) post "{\"$cmd\":$(onoff "${2:?on|off}")}" ;;
  zoom) [[ "${2:-}" =~ ^[0-3]$ ]] || { echo "zoom 0-3" >&2; exit 2; }; post "{\"zoom\":$2}" ;;
  tags) [[ "${2:-}" =~ ^(auto|all|off)$ ]] || { echo "tags auto|all|off" >&2; exit 2; }; post "{\"tags\":\"$2\"}" ;;
  theme) [[ "${2:-}" =~ ^(color|green|amber|white|blue)$ ]] || { echo "theme color|green|amber|white|blue" >&2; exit 2; }; post "{\"theme\":\"$2\"}" ;;
  gif|shuffle) post "{\"$cmd\":$(date +%s%3N)}" ;;
  state) curl -fsS "$URL/state"; echo ;;
  status) cat "${POLYWX_DATA:-/var/lib/polywx}/display-status.json" 2>/dev/null || curl -fsS "$URL/state"; echo ;;
  locations) curl -fsS "$URL/api/locations"; echo ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
