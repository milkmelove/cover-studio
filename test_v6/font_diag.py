#!/usr/bin/env python3
"""Diagnose Google Fonts loading in the sandbox test browser: is the
Anton measured by canvas the real Anton or a fallback? Reports
document.fonts.check, fonts.status, FontFace states, and measureText
widths for Anton vs generic sans at several times after load.
Uses ~/workspace/booktok/render/venv."""
import functools, http.server, socketserver, threading, time
from pathlib import Path

BASE = Path.home() / "workspace/booktok/reel-covers/cover-studio"
PORT = 8159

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
        pg.on("console", lambda m: print("CONSOLE", m.type, m.text) if m.type == "error" else None)
        pg.goto(f"http://127.0.0.1:{PORT}/index.html")
        for wait_s in (2, 6, 12):
            pg.wait_for_timeout(wait_s * 1000 if wait_s == 2 else (wait_s - 6) * 1000 if wait_s == 12 else 4000)
            out = pg.evaluate("""() => {
              const c = document.createElement('canvas').getContext('2d');
              function w(font, size, text) {
                c.font = '400 ' + size + 'px ' + font;
                return Math.round(c.measureText(text).width);
              }
              const faces = [];
              document.fonts.forEach(f => faces.push(f.family + ' ' + f.weight + ' ' + f.status));
              return {
                status: document.fonts.status,
                checkAnton: document.fonts.check('400 100px "Anton"'),
                checkFjalla: document.fonts.check('400 100px "Fjalla One"'),
                faces,
                anton100: w('"Anton", sans-serif', 100, 'MY SECRET TO'),
                sans100: w('sans-serif', 100, 'MY SECRET TO'),
                anton200: w('"Anton", sans-serif', 200, 'MY SECRET TO'),
              };
            }""")
            print(f"--- after ~{wait_s}s ---")
            for k, v in out.items():
                print(f"  {k}: {v}")
        b.close()

if __name__ == "__main__":
    main()
