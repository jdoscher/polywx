#!/usr/bin/env bash
# Grab what the polywx display shows right now, through the same handshake the MCP server uses.
#   scripts/screenshot.sh OUT.png [full|half]
set -euo pipefail
out="${1:?usage: screenshot.sh OUT.png [full|half]}"
scale=$([[ "${2:-full}" == half ]] && echo 0.5 || echo 1)
req="${POLYWX_DATA:-/var/lib/polywx}/requests"
id=$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
echo "{\"scale\": $scale}" > "$req/$id.shot"
for _ in $(seq 50); do
  sleep 0.2
  if [[ -f "$req/$id.png" ]]; then mv "$req/$id.png" "$out"; echo "$out"; exit 0; fi
done
rm -f "$req/$id.shot"
echo "the display didn't answer (is it running?)" >&2
exit 1
