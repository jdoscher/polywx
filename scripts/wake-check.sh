#!/usr/bin/env bash
# Relaunch the polywx window if it is open but has stopped reporting (a page frozen by suspend, a hung renderer).
# Run as root after resume by the system-sleep hook that install.sh writes; safe to run by hand any time.
# A window the user closed (Alt+F4) stays closed: only a running-but-silent copy is replaced.
#   sudo scripts/wake-check.sh [MAX_AGE_S]
set -euo pipefail
cd "$(dirname "$0")/.."
max_age="${1:-45}"
status="${POLYWX_DATA:-/var/lib/polywx}/display-status.json"
user=$(loginctl list-sessions --no-legend | awk '$4=="seat0"{print $3; exit}')
[[ -n "$user" ]] || { echo "wake-check: nobody on seat0"; exit 0; }
prof="/home/$user/.local/share/polywx/chromium"
pgrep -u "$user" -f -- "--user-data-dir=$prof" >/dev/null || { echo "wake-check: polywx window not open"; exit 0; }
t=$(python3 -c 'import json,sys; print(int(json.load(open(sys.argv[1]))["time"]))' "$status" 2>/dev/null || echo 0)
age=$(( $(date +%s) - t ))
if (( age <= max_age )); then echo "wake-check: page alive (${age}s)"; exit 0; fi
echo "wake-check: page silent for ${age}s, relaunching"
bash scripts/open-desktop.sh "$user"
