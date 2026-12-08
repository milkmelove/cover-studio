#!/usr/bin/env python3
"""Measure the fix headlines at 200px Anton in the app's browser canvas,
to see why monte-secret shrank to 168px. Prints measureText widths for
each fix line and what a greedy wrap of the Monte headline produces.
Uses ~/workspace/booktok/render/venv."""
import functools, http.server, socketserver, threading
from pathlib import Path

BASE = Path.home() / "workspace/booktok/reel-covers/cover-studio"
PORT = 8158

def serve():
    socketserver.TCPServer.allow_reuse_address = True
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(BASE))
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd

def main():
    from playwright.sync_api import sync_playwright
    serve()
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1280, "height": 900})
        pg.goto(f"http://127.0.0.1:{PORT}/index.html")
        pg.wait_for_timeout(3000)
        pg.evaluate("document.fonts.load('400 200px Anton')")
        pg.wait_for_timeout(1500)
        out = pg.evaluate("""() => {
          const c = document.createElement('canvas').getContext('2d');
          const lines = ['MY SECRET TO', 'READING SO', 'MANY BOOKS',
                         '44 BOOKS.', '14 WERE', 'WORTH IT.',
                         'READING SO MANY', 'TO READING SO', 'MY SECRET',
                         'TO READING', 'SO MANY', 'BOOKS'];
          const res = {};
          [200, 196, 192, 180, 168].forEach(size => {
            c.font = '400 ' + size + 'px Anton, "Arial Black", sans-serif';
            res[size] = {};
            lines.forEach(l => { res[size][l] = Math.round(c.measureText(l).width); });
          });
          return res;
        }""")
        for size in ["200", "196", "192", "180", "168"]:
            print(f"--- {size}px Anton ---")
            for line, w in out[size].items():
                print(f"  {line!r:22} {w}")
        b.close()

if __name__ == "__main__":
    main()
