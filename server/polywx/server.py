"""polywx server: serves the web app, proxies the wxterm collectors and builds terrain grids.

Stdlib only. The browser talks to this one origin:

  GET /                      the app (web/)
  GET /api/locations         location names in toggle order, from wxterm's locations/order
  GET /api/<loc>/<endpoint>  proxied to that location's wxterm collector (all, geo, radar, aircraft, ...)
  GET/POST /state             display state (layers, zoom, theme, location and GIF requests); POST merges keys;
                             GET also lists pending screenshot requests
  POST /shot/<id>             the page's PNG for requests/<id>.shot
  POST /gif/<sid>/<n>, /done  GIF frames from the page, then build the GIF into gifs/ (ffmpeg)
  POST /status               the page reports what it is showing (display-status.json)
  GET /radar/<loc>?w=&h=      the radar loop for loc's map square (kept warm in the collectors)
  GET /terrain/<loc>         elevation grid around the location's home point (AWS Terrain Tiles, cached on disk)

Settings (environment):
  POLYWX_BIND        127.0.0.1           listen address (keep it local: the collectors reveal home coordinates)
  POLYWX_PORT        8180
  POLYWX_WXTERM_DIR  /opt/wxterm         wxterm checkout whose locations/order names the collectors
  POLYWX_COLLECTORS  (unset)             override: "home=http://127.0.0.1:8091,sf=http://127.0.0.1:8093"
  POLYWX_DATA        ~/.local/share/polywx   cache directory (terrain grids)
  POLYWX_UA          polywx (+https://github.com/jdoscher/polywx)   User-Agent for outside requests
"""
from __future__ import annotations

import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "web"
BIND = os.environ.get("POLYWX_BIND", "127.0.0.1")
PORT = int(os.environ.get("POLYWX_PORT", "8180"))
WXTERM_DIR = Path(os.environ.get("POLYWX_WXTERM_DIR", "/opt/wxterm"))
DATA = Path(os.environ.get("POLYWX_DATA") or Path.home() / ".local/share/polywx")
UA = os.environ.get("POLYWX_UA", "polywx (+https://github.com/jdoscher/polywx)")

# Collector endpoints the browser may reach (read-only GETs).
PROXY_OK = {"all", "geo", "radar", "aircraft", "routes", "tle", "aprs", "quakes", "fires", "refresh"}

# Display state shared by the page and scripts/polywxctl.sh: layers, zoom, and a location request (never kept
# across a restart: the page always starts on the first location). The page reports what it shows in STATUS.
STATE = Path(os.environ.get("POLYWX_STATE") or DATA / "state.json")
STATUS = STATE.with_name("display-status.json")
STATE_KEYS = {"location", "radar", "air", "space", "aprs", "quakes", "fires", "zoom", "tags", "theme", "gif", "shuffle"}
# Screenshot handshake (shared with wxterm's MCP server): a client drops requests/<id>.shot (JSON {"scale": 0.5|1});
# the page sees it in GET /state, composes the screen and POSTs the PNG to /shot/<id>, saved as requests/<id>.png.
REQUESTS = STATE.with_name("requests")
GIFS = Path(os.environ.get("POLYWX_GIF_DIR") or STATE.with_name("gifs"))
GIF_HOLD = 6          # extra copies of the newest radar frame at the end of a GIF loop
GIF_TTL_S = 600       # a recording whose "done" never arrives is dropped after this long
GIF_SESSIONS = 3      # at most this many recordings held in memory at once
_gif_frames: dict[str, dict[int, bytes]] = {}
_gif_started: dict[str, float] = {}
_gif_lock = threading.Lock()


def _gif_prune(now: float) -> None:
    """Drop abandoned recordings (the page reloaded or the display stopped mid-GIF), oldest first beyond the cap."""
    for sid in [k for k, t in _gif_started.items() if now - t > GIF_TTL_S]:
        _gif_frames.pop(sid, None)
        _gif_started.pop(sid, None)
    while len(_gif_started) > GIF_SESSIONS:
        oldest = min(_gif_started, key=_gif_started.get)
        _gif_frames.pop(oldest, None)
        _gif_started.pop(oldest, None)


def pending_shots() -> list[dict]:
    out = []
    for f in sorted(REQUESTS.glob("*.shot")) if REQUESTS.is_dir() else []:
        if re.fullmatch(r"[0-9a-f]{8,32}", f.stem) and not f.with_suffix(".png").exists():
            try:
                scale = float(json.loads(f.read_text() or "{}").get("scale", 0.5))
            except (OSError, ValueError):
                scale = 0.5
            out.append({"id": f.stem, "scale": scale})
    return out


def make_gif(frames: list[bytes], name: str, step_s: float) -> Path:
    """PNG frames -> an optimised looping GIF with ffmpeg (palette from the frames, no dithering)."""
    import subprocess
    import tempfile
    GIFS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        seq = frames + [frames[-1]] * GIF_HOLD
        for k, data in enumerate(seq):
            Path(tmp, f"f{k:03d}.png").write_bytes(data)
        out = GIFS / name
        vf = ("fps=10,split[a][b];[a]palettegen=max_colors=64:stats_mode=diff[p];"
              "[b][p]paletteuse=dither=none:diff_mode=rectangle")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", f"{1 / step_s:.4f}", "-i", f"{tmp}/f%03d.png",
                        "-vf", vf, "-loop", "0", str(out.with_suffix(".tmp.gif"))], check=True, timeout=300)
        out.with_suffix(".tmp.gif").replace(out)
        out.chmod(0o664)
    return out
_state_lock = threading.Lock()


def read_state() -> dict:
    try:
        return json.loads(STATE.read_text())
    except (OSError, ValueError):
        return {}


def write_json(path: Path, obj: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, indent=1))
    tmp.replace(path)

# Terrain: a square of TERRAIN_HALF_KM around home sampled on an N x N grid.
TERRAIN_N = int(os.environ.get("POLYWX_TERRAIN_N", "48"))
TERRAIN_HALF_KM = float(os.environ.get("POLYWX_TERRAIN_HALF_KM", "140"))
_terrain_lock = threading.Lock()


def collectors() -> dict[str, str]:
    """name -> base URL, in toggle order."""
    env = os.environ.get("POLYWX_COLLECTORS", "").strip()
    out: dict[str, str] = {}
    if env:
        for part in env.split(","):
            name, _, url = part.partition("=")
            if name.strip() and url.strip():
                out[name.strip()] = url.strip().rstrip("/")
        return out
    order = WXTERM_DIR / "locations" / "order"
    try:
        lines = order.read_text().splitlines()
    except OSError:
        return {"home": "http://127.0.0.1:8091"}
    only = set(os.environ.get("WXTERM_ONLY", "").split())
    for line in lines:
        line = line.split("#", 1)[0].split()
        if len(line) >= 2 and line[1].isdigit():
            name = line[0]
            if only and name not in only:
                continue
            if (WXTERM_DIR / "locations" / f"{name}.env").exists() or not (WXTERM_DIR / "locations").exists():
                out[name] = f"http://127.0.0.1:{line[1]}"
    return out or {"home": "http://127.0.0.1:8091"}


def http_get(url: str, timeout: float = 20) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def terrain_bbox(lat: float, lon: float, half_km: float) -> tuple[float, float, float, float]:
    dlat = half_km / 110.574
    dlon = half_km / (111.320 * math.cos(math.radians(lat)))
    return lon - dlon, lon + dlon, lat - dlat, lat + dlat


TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
TILE_Z = int(os.environ.get("POLYWX_TERRAIN_ZOOM", "9"))


def _png_rgb(data: bytes) -> tuple[int, int, int, bytes]:
    """Decode an 8-bit RGB/RGBA non-interlaced PNG: (width, height, bytes per pixel, raw pixel rows)."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    pos, idat, w = 8, b"", 0
    h = depth = ctype = 0
    while pos < len(data):
        ln = int.from_bytes(data[pos:pos + 4], "big")
        typ, body = data[pos + 4:pos + 8], data[pos + 8:pos + 8 + ln]
        if typ == b"IHDR":
            w, h, depth, ctype = int.from_bytes(body[0:4], "big"), int.from_bytes(body[4:8], "big"), body[8], body[9]
            if depth != 8 or ctype not in (2, 6) or body[12] != 0:
                raise ValueError(f"unsupported PNG (depth {depth}, type {ctype})")
        elif typ == b"IDAT":
            idat += body
        pos += 12 + ln
    bpp = 3 if ctype == 2 else 4
    raw, stride = zlib.decompress(idat), w * bpp
    out, prev = bytearray(), bytearray(stride)
    for r in range(h):
        f, line = raw[r * (stride + 1)], bytearray(raw[r * (stride + 1) + 1:(r + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if f == 1:
                line[i] = (line[i] + a) & 255
            elif f == 2:
                line[i] = (line[i] + b) & 255
            elif f == 3:
                line[i] = (line[i] + ((a + b) >> 1)) & 255
            elif f == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        out += line
        prev = line
    return w, h, bpp, bytes(out)


def _tile_xy(lat: float, lon: float, z: int) -> tuple[float, float]:
    n = 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def build_terrain(lat: float, lon: float, n: int, half_km: float) -> dict:
    """Elevation (m, negative = sea floor) on an n x n grid, rows north to south, columns west to east.

    Samples AWS Terrain Tiles (terrarium PNG, free, no key; Mapzen/Tilezen sources incl. SRTM, GMTED, ETOPO1).
    """
    lon0, lon1, lat0, lat1 = terrain_bbox(lat, lon, half_km)
    z = TILE_Z
    tiles: dict[tuple[int, int], tuple[int, int, bytes]] = {}
    x0, y0 = _tile_xy(lat1, lon0, z)
    x1, y1 = _tile_xy(lat0, lon1, z)
    for tx in range(int(x0), int(x1) + 1):
        for ty in range(int(y0), int(y1) + 1):
            for attempt in range(3):
                try:
                    w, h, bpp, px = _png_rgb(http_get(TILE_URL.format(z=z, x=tx, y=ty), timeout=30))
                    tiles[(tx, ty)] = (w, bpp, px)
                    break
                except (urllib.error.URLError, TimeoutError, ValueError):
                    if attempt == 2:
                        raise
                    time.sleep(2)

    def elev(la: float, lo: float) -> float:
        fx, fy = _tile_xy(la, lo, z)
        w, bpp, px = tiles[(int(fx), int(fy))]
        i = (min(int((fy % 1) * w), w - 1) * w + min(int((fx % 1) * w), w - 1)) * bpp
        return px[i] * 256 + px[i + 1] + px[i + 2] / 256 - 32768

    out = []
    for j in range(n):
        la = lat1 - (lat1 - lat0) * j / (n - 1)
        for i in range(n):
            out.append(round(elev(la, lon0 + (lon1 - lon0) * i / (n - 1)), 1))
    return {"n": n, "half_km": half_km, "center": [lat, lon], "bbox": [lon0, lon1, lat0, lat1], "elev": out,
            "source": f"AWS Terrain Tiles (terrarium z{z})"}


def terrain_for(loc: str, base: str) -> dict:
    home = json.loads(http_get(f"{base}/api/all", timeout=10)).get("home") or {}
    lat, lon = float(home["lat"]), float(home["lon"])
    key = f"terrain-{lat:.3f}_{lon:.3f}-{TERRAIN_N}-{TERRAIN_HALF_KM:g}-z{TILE_Z}.json"
    path = DATA / key
    with _terrain_lock:
        if path.exists():
            return json.loads(path.read_text())
        t = build_terrain(lat, lon, TERRAIN_N, TERRAIN_HALF_KM)
        DATA.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(t, separators=(",", ":")))
        tmp.replace(path)
        return t


RADAR_W = RADAR_H = 160   # the page's radar grid (~1.75 km cells over the 280 km map)
WARM_S = int(os.environ.get("POLYWX_WARM_S", "60"))


def radar_path(loc: str, base: str, w: int = RADAR_W, h: int = RADAR_H) -> str:
    """Collector radar URL for the map square of loc. The page and the warmer use the same bbox, so the collector's
    per-(frame, size, bbox) cache serves every switch."""
    lon0, lon1, lat0, lat1 = terrain_for(loc, base)["bbox"]
    return f"{base}/api/radar?w={w}&h={h}&bbox={lon0:.4f},{lon1:.4f},{lat0:.4f},{lat1:.4f}"


def warm_forever():
    """Keep every location switch instant: build missing terrain grids once, then ask each collector for the map's
    radar grid every WARM_S seconds, so only new frames are ever sampled (a cold 13-frame loop costs the collector
    2-5 s of CPU, which is what a location switch waited for)."""
    while True:
        for loc, base in collectors().items():
            try:
                http_get(radar_path(loc, base), timeout=120)
            except Exception as e:  # noqa: BLE001 - keep warming the others
                print(f"warm {loc}: {e}", flush=True)
        time.sleep(WARM_S)


class Handler(SimpleHTTPRequestHandler):
    server_version = "polywx"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    def log_message(self, format, *args):  # noqa: A002 - quiet: only errors
        if len(args) > 1 and str(args[1]).startswith(("4", "5")):
            super().log_message(format, *args)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, obj, code: int = 200):
        body = json.dumps(obj, separators=(",", ":")).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self, limit: int) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ValueError("too large")
        return self.rfile.read(n)

    def do_POST(self):  # noqa: N802
        path = urllib.parse.urlsplit(self.path).path
        parts = [p for p in path.split("/") if p]
        # binary uploads from the page: a screenshot, or GIF frames then "done"
        if len(parts) == 2 and parts[0] == "shot" and re.fullmatch(r"[0-9a-f]{8,32}", parts[1]):
            data = self._body(30 << 20)
            if REQUESTS.joinpath(f"{parts[1]}.shot").exists():
                tmp = REQUESTS / f"{parts[1]}.tmp"
                tmp.write_bytes(data)
                tmp.chmod(0o664)
                tmp.replace(REQUESTS / f"{parts[1]}.png")
                REQUESTS.joinpath(f"{parts[1]}.shot").unlink(missing_ok=True)
            return self._json({"ok": True})
        if len(parts) == 3 and parts[0] == "gif" and re.fullmatch(r"[0-9a-z]{6,32}", parts[1]):
            sid = parts[1]
            if parts[2].isdigit():
                data = self._body(30 << 20)
                with _gif_lock:
                    now = time.time()
                    if sid not in _gif_started:
                        _gif_started[sid] = now
                        _gif_prune(now)
                    frames = _gif_frames.setdefault(sid, {})
                    if len(frames) >= 60:
                        return self._json({"error": "too many frames"}, 400)
                    frames[int(parts[2])] = data
                    return self._json({"ok": True, "frames": len(frames)})
            if parts[2] == "done":
                try:
                    opts = json.loads(self._body(4096) or b"{}")
                except ValueError:
                    opts = {}
                with _gif_lock:
                    frames = _gif_frames.pop(sid, {})
                    _gif_started.pop(sid, None)
                if not frames:
                    return self._json({"error": "no frames"}, 400)
                loc = re.sub(r"[^a-z0-9]", "", str(opts.get("location", "map")).lower())[:20] or "map"
                name = time.strftime(f"polywx-{loc}-%Y%m%d-%H%M%S.gif")
                try:
                    out = make_gif([frames[k] for k in sorted(frames)], name, float(opts.get("step", 0.5)))
                except Exception as e:  # noqa: BLE001 - report to the page
                    return self._json({"error": f"gif: {e}"}, 500)
                return self._json({"ok": True, "file": str(out), "bytes": out.stat().st_size})
        try:
            body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 65536)) or b"{}")
            if not isinstance(body, dict):
                raise ValueError("expected an object")
        except ValueError as e:
            return self._json({"error": str(e)}, 400)
        if path == "/state":
            with _state_lock:
                st = read_state()
                st.update({k: v for k, v in body.items() if k in STATE_KEYS})
                write_json(STATE, st)
            return self._json({"state": st, "mtime": STATE.stat().st_mtime})
        if path == "/status":
            write_json(STATUS, {**body, "reported": time.time()})
            return self._json({"ok": True})
        return self._json({"error": "not found"}, 404)

    def do_GET(self):  # noqa: N802
        url = urllib.parse.urlsplit(self.path)
        parts = [p for p in url.path.split("/") if p]
        if parts == ["state"]:
            try:
                mtime = STATE.stat().st_mtime
            except OSError:
                mtime = 0
            return self._json({"state": read_state(), "mtime": mtime, "shots": pending_shots()})
        if parts[:2] == ["api", "locations"]:
            return self._json({"locations": list(collectors())})
        if len(parts) == 3 and parts[0] == "api":
            loc, ep = parts[1], parts[2]
            base = collectors().get(loc)
            if not base or ep not in PROXY_OK:
                return self._json({"error": "unknown location or endpoint"}, 404)
            try:
                q = f"?{url.query}" if url.query else ""
                body = http_get(f"{base}/api/{ep}{q}", timeout=25)
            except (urllib.error.URLError, TimeoutError, OSError) as e:
                return self._json({"error": f"collector {loc}: {e}"}, 502)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return None
        if len(parts) == 2 and parts[0] == "radar":
            base = collectors().get(parts[1])
            if not base:
                return self._json({"error": "unknown location"}, 404)
            q = urllib.parse.parse_qs(url.query)
            try:
                w = max(2, min(400, int(q.get("w", [RADAR_W])[0])))
                h = max(2, min(400, int(q.get("h", [RADAR_H])[0])))
                body = http_get(radar_path(parts[1], base, w, h), timeout=60)
            except Exception as e:  # noqa: BLE001
                return self._json({"error": f"radar {parts[1]}: {e}"}, 502)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return None
        if len(parts) == 2 and parts[0] == "terrain" and re.fullmatch(r"[a-z0-9_-]+", parts[1]):
            base = collectors().get(parts[1])
            if not base:
                return self._json({"error": "unknown location"}, 404)
            try:
                return self._json(terrain_for(parts[1], base))
            except Exception as e:  # noqa: BLE001 - report any failure to the page
                return self._json({"error": f"terrain: {e}"}, 502)
        return super().do_GET()


def main():
    srv = ThreadingHTTPServer((BIND, PORT), Handler)
    if WARM_S > 0:
        threading.Thread(target=warm_forever, daemon=True, name="warm").start()
    print(f"polywx on http://{BIND}:{PORT}/  locations: {', '.join(collectors())}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
