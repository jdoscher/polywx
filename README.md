# polywx

A full-screen weather display drawn like an 80s vector arcade game: every map line and panel frame is a straight
line segment on black. The rain front moves across the map as hatched outlines from the radar loop; the side panels
show current conditions, the next 48 hours, tides and the outlook.

| | |
|---|---|
| ![Paris, green phosphor](docs/gifs/polywx-paris-green.gif) | ![London, full colour](docs/gifs/polywx-london-color.gif) |
| Paris, green phosphor | London, full colour |
| ![San Francisco, amber](docs/gifs/polywx-sf-amber.gif) | ![Seattle, white](docs/gifs/polywx-seattle-white.gif) |
| San Francisco, amber | Seattle, white |
| ![Tokyo, blue](docs/gifs/polywx-tokyo-blue.gif) | |
| Tokyo, blue | |

Each GIF is one pass of the 2-hour radar loop, saved by polywx itself (`g`). Light rain is outlined with a wide slant
hatch, moderate with a counter-slant, heavy with a crosshatch; aircraft, spacecraft and earthquakes sit on top.

polywx is the 3D sibling of [wxterm](https://github.com/jdoscher/wxterm). It draws nothing it fetches itself except
terrain: all weather comes from wxterm's collector containers (one per location), which this app reads through a small
local server.

**Status: early.** Running on one test machine.

## Pieces

| Path | What |
|---|---|
| `server/polywx/` | stdlib Python server: serves `web/`, proxies `/api/<location>/<endpoint>` to the wxterm collectors, builds and caches terrain grids from AWS Terrain Tiles |
| `web/` | the app, no build step: Three.js vector map (`js/scene.js`), HUD in SVG (`js/hud.js`), vector line drawing (`js/draw.js`) |
| `web/fonts/` | Share Tech Mono (SIL OFL 1.1); `scripts/fetch-fonts.sh` refetches them |
| `web/vendor/three/` | Three.js r187 (MIT), vendored |
| `web/vendor/satellite/` | satellite.js 7.2 (MIT), vendored, for SGP4 |
| `web/js/layers.js` | aircraft, spacecraft, APRS, quake and fire layers |
| `scripts/install.sh`, `scripts/polywxctl.sh` | service + autostart install; remote control |
| `scripts/dev-server.sh` | start/restart the server for testing |
| `scripts/shot.sh` | headless Chromium screenshot |

## Install (Debian desktop)

```bash
# wxterm's collectors must be running (polywx reads /opt/wxterm/locations/order)
sudo DESKTOP_USER=$USER scripts/install.sh
```

This runs the server as a `polywx` system service on 127.0.0.1:8180 (state and terrain cache in `/var/lib/polywx`)
and adds a GNOME autostart entry that opens it fullscreen in its own Chromium profile at login. Alt+F4 closes it.
For a quick look without installing: `cd server && python3 -m polywx`, then open http://127.0.0.1:8180/.

`?loc=NAME` opens a detached preview of another location that never touches the shared state.

## Keys and control

| Key | `polywxctl` | What |
|---|---|---|
| `l` / `h` | `location NAME` | next location / back home (always starts on the first location) |
| `w` | `radar on\|off` | radar loop: rain-front outlines with hatching |
| `a` | `air on\|off` | aircraft (ADS-B) with trails |
| `o` | `space on\|off` | spacecraft (CelesTrak, SGP4 in the browser) with +/-90 s tracks |
| `x` | `aprs on\|off` | APRS stations (only where the collector has an APRS call) |
| `e` | `quakes on\|off` | earthquakes, past week |
| `i` | `fires on\|off` | wildfires and perimeters |
| `+` `-` | `zoom 0-3` | zoom toward home |
| `t` | `tags auto\|all\|off` | labels on aircraft, spacecraft, APRS |
| `c` | `theme color\|green\|amber\|white\|blue` | full colour or a single-phosphor tube |
| `g` | `gif` | save one pass of the radar loop as a GIF into the gifs folder (`~/gifs` for admins) |
| `s` | `shuffle` | burn-in guard now: swap the side columns and shift a few pixels (also every 15 min, `?shuffle=MIN`) |

Layers, zoom, tags and theme are saved; the location is not. `polywxctl status` prints what the display reports it
shows, and `scripts/screenshot.sh OUT.png` saves exactly what's on screen.

## Screenshots, GIFs and MCP

The page composes its own captures (the map canvas, the HUD SVG and the map labels, with the theme applied), so
nothing needs access to the desktop compositor. Captures use the panel's native pixels on a scaled desktop.

The MCP server is wxterm's, unchanged: run wxterm's collectors with `MCP=yes`-style settings in their `.env` and
`STATE_DIR` pointing at polywx's data folder (`/var/lib/polywx`) with `KIOSK_GID` set to the `polywx` group. polywx
writes `display-status.json` in wxterm's field names and answers the `requests/<id>.shot` handshake, so `get_status`
and `screenshot` work as they do on a wxterm kiosk.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `POLYWX_BIND` | `127.0.0.1` | listen address; keep it local, the collectors reveal home coordinates |
| `POLYWX_PORT` | `8180` | port |
| `POLYWX_WXTERM_DIR` | `/opt/wxterm` | wxterm checkout whose `locations/order` names the collectors |
| `POLYWX_COLLECTORS` | unset | override, e.g. `home=http://127.0.0.1:8091,sf=http://127.0.0.1:8093` |
| `POLYWX_DATA` | `~/.local/share/polywx` | terrain cache, `state.json`, `display-status.json` (`/var/lib/polywx` when installed) |
| `POLYWX_TERRAIN_HALF_KM` | `140` | half-width of the map square (km) |
| `POLYWX_TERRAIN_N` | `48` | land/sea mask grid size |
| `POLYWX_TERRAIN_ZOOM` | `9` | terrain tile zoom |

## Tests

```bash
python3 -m pytest        # server: GIF upload housekeeping, PNG decoder
```

For timing, open `http://127.0.0.1:8180/?loc=home&bench=1&shuffle=0` with the browser console open: it visits every
location once and logs how long each switch took.

## Credits

- Weather, radar, tides, aircraft, spacecraft elements, quakes and fires: [wxterm](https://github.com/jdoscher/wxterm)'s
  collectors and their sources (NWS, Open-Meteo, NOAA CO-OPS, RainViewer, ADS-B, CelesTrak, USGS, EMSC, NIFC, GDACS).
- Land/sea outline: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen/Tilezen; SRTM, GMTED,
  ETOPO1 and others).
- [Three.js](https://threejs.org/) (MIT) and [satellite.js](https://github.com/shashwatak/satellite-js) (MIT), vendored.
- [Share Tech Mono](https://fonts.google.com/specimen/Share+Tech+Mono) by Carrois Type Design (SIL OFL 1.1,
  `web/fonts/OFL.txt`).

MIT licence.
