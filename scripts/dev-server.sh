#!/usr/bin/env bash
# Start (or restart) the polywx server in the background for testing; logs to /tmp/polywx.log.
#   scripts/dev-server.sh [stop]
set -euo pipefail
cd "$(dirname "$0")/../server"
pidf=/tmp/polywx.pid
if [[ -f $pidf ]] && kill -0 "$(cat $pidf)" 2>/dev/null; then kill "$(cat $pidf)"; sleep 0.5; fi
[[ "${1:-}" == stop ]] && exit 0
nohup python3 -m polywx > /tmp/polywx.log 2>&1 < /dev/null &
echo $! > $pidf
sleep 1
cat /tmp/polywx.log
