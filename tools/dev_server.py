#!/usr/bin/env python3
"""
Local preview of the Line Network site, no Cloudflare account needed.

Mimics the routes in _worker.js that the static pages rely on:

    /snow/...                    -> snowline/site/...
    /snow/shared/...             -> _shared/...
    /snow/api/tile/{date}/{f}    -> snowline/site/data_10m/{date}/{f}  (R2 in production)
    /river/...                   -> riverline/site/...

With --live, anything under /snow/api/ that isn't on disk (tiles, terrain, wind,
webcams) is read from the live site, so a fresh clone shows the real map. Only
GET is passed on; feedback is never sent.

Usage (from the repo root):
    python tools/dev_server.py            # http://localhost:8787/snow/
    python tools/dev_server.py --live     # with the live site's tiles
    python tools/dev_server.py --port 9000
"""

from __future__ import annotations

import argparse
import http.server
import mimetypes
import posixpath
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ROUTES = [
    ("/snow/api/tile/", ROOT / "snowline/site/data_10m"),
    ("/snow/api/terrain/", ROOT / "snowline/site/terrain"),
    ("/snow/api/wind/", ROOT / "snowline/site/data/wind"),
    ("/snow/shared/", ROOT / "_shared"),
    ("/snow/", ROOT / "snowline/site"),
    ("/river/", ROOT / "riverline/site"),
]
LIVE = "https://line.itogeospatial.com"
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("application/javascript", ".js")


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        # Same as the worker: /snow and /river need their trailing slash or
        # the pages' relative links resolve against the site root.
        p = urllib.parse.urlsplit(self.path)
        if p.path in ("/", "/snow", "/river"):
            self.send_response(301)
            self.send_header("Location", ("/snow" if p.path == "/" else p.path) + "/" + (("?" + p.query) if p.query else ""))
            self.end_headers()
            return
        if self.server.live and p.path.startswith("/snow/api/") and not Path(self.translate_path(self.path)).exists():
            return self.from_live()
        super().do_GET()

    def from_live(self):
        req = urllib.request.Request(self.server.live + self.path, headers={"User-Agent": "snowline-dev/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                status, kind, body = r.status, r.headers.get("Content-Type", ""), r.read()
        except urllib.error.HTTPError as e:
            status, kind, body = e.code, "text/plain", b""
        except OSError:
            status, kind, body = 502, "text/plain", b""
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def translate_path(self, path):
        path = urllib.parse.unquote(urllib.parse.urlsplit(path).path)
        for prefix, base in ROUTES:
            if path.startswith(prefix):
                rel = posixpath.normpath(path[len(prefix):]).lstrip("/")
                if rel.startswith(".."):
                    return str(base / "__nope__")
                target = base / rel if rel not in ("", ".") else base
                if target.is_dir():
                    target = target / "index.html"
                elif not target.exists() and target.with_suffix(".html").exists():
                    target = target.with_suffix(".html")
                return str(target)
        return str(ROOT / "__nope__")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--live", nargs="?", const=LIVE, metavar="SITE", help="read missing tiles, wind and webcams from the live site (or from SITE, such as a branch preview)")
    args = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    srv.live = args.live
    print(f"Snowline:  http://localhost:{args.port}/snow/")
    print(f"RiverLine: http://localhost:{args.port}/river/")
    srv.serve_forever()


if __name__ == "__main__":
    main()
