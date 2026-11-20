"""Server tests: GIF upload housekeeping and the PNG decoder. Run: python3 -m pytest tests (from the repo root)."""
import io
import json
import os
import sys
import tempfile
import threading
import urllib.request
import zlib
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
os.environ.setdefault("POLYWX_DATA", tempfile.mkdtemp())
from polywx import server  # noqa: E402


def _post(port, path, body: bytes):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=body, method="POST")
    with urllib.request.urlopen(req, timeout=5) as r:
        return json.loads(r.read())


def _serve():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def test_abandoned_gif_recordings_are_dropped(monkeypatch):
    server._gif_frames.clear()
    server._gif_started.clear()
    srv, port = _serve()
    try:
        clock = [1000.0]
        monkeypatch.setattr(server.time, "time", lambda: clock[0])
        _post(port, "/gif/abandoned1/0", b"x" * 100)
        assert "abandoned1" in server._gif_frames
        clock[0] += server.GIF_TTL_S + 1
        _post(port, "/gif/fresh0001/0", b"y")
        assert "abandoned1" not in server._gif_frames and "abandoned1" not in server._gif_started
        assert "fresh0001" in server._gif_frames
    finally:
        srv.shutdown()


def test_gif_sessions_are_capped():
    server._gif_frames.clear()
    server._gif_started.clear()
    srv, port = _serve()
    try:
        for k in range(server.GIF_SESSIONS + 2):
            _post(port, f"/gif/session{k:02d}/0", b"z")
        assert len(server._gif_frames) == server.GIF_SESSIONS
        assert "session00" not in server._gif_frames      # oldest went first
    finally:
        srv.shutdown()


def _png(w, h, rows, ctype=2):
    bpp = 3 if ctype == 2 else 4
    raw = b"".join(b"\x00" + bytes(r) for r in rows)
    def chunk(t, d):
        return len(d).to_bytes(4, "big") + t + d + zlib.crc32(t + d).to_bytes(4, "big")
    ihdr = w.to_bytes(4, "big") + h.to_bytes(4, "big") + bytes([8, ctype, 0, 0, 0])
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""), bpp


def test_png_decoder_reads_rgb_rows():
    rows = [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]]
    data, bpp = _png(2, 2, rows)
    w, h, got_bpp, px = server._png_rgb(data)
    assert (w, h, got_bpp) == (2, 2, bpp)
    assert px == bytes(sum(rows, []))
