#!/usr/bin/env bash
# Open polywx fullscreen in the logged-in desktop session of USER (default: the seat0 user), using a
# dedicated Chromium profile so it never touches that user's own browser. Close it with Alt+F4.
#   sudo scripts/open-desktop.sh [USER] [URL] [stop]
set -euo pipefail
user="${1:-$(loginctl list-sessions --no-legend | awk '$4=="seat0"{print $3; exit}')}"
url="${2:-http://127.0.0.1:8180/}"
uid=$(id -u "$user")
rt=/run/user/$uid
wl=$(basename "$(ls "$rt"/wayland-? 2>/dev/null | head -1)")
[[ -n "$wl" ]] || { echo "no Wayland session for $user"; exit 1; }
prof="/home/$user/.local/share/polywx/chromium"
sudo -u "$user" mkdir -p "$prof"
if pkill -u "$user" -f -- "--user-data-dir=$prof"; then sleep 2; fi   # replace a running copy
[[ "${3:-}" == stop ]] && exit 0
sudo -u "$user" env XDG_RUNTIME_DIR="$rt" WAYLAND_DISPLAY="$wl" DBUS_SESSION_BUS_ADDRESS="unix:path=$rt/bus" \
  setsid chromium --ozone-platform=wayland --user-data-dir="$prof" --kiosk --no-first-run --noerrdialogs \
  --disable-session-crashed-bubble --disable-infobars --password-store=basic --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --app="$url" \
  > /tmp/polywx-chromium.log 2>&1 < /dev/null &
echo "opened $url for $user on $wl"
