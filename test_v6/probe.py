#!/usr/bin/env python3
"""Probe analyzeFrame features across both real clips + the mixed clip,
so the v6 rankTreatments 'clearly better' thresholds are set from data,
not guessed. Prints bandLum / accent / accentSat per seek time.
Uses ~/workspace/booktok/render/venv. Quick — no face detection."""
import functools, http.server, socketserver, threading
from pathlib import Path

BASE = Path.home() / "workspace/booktok/reel-covers/cover-studio"
DESK = Path.home() / "workspace/booktok/voice-src/ig/18116601656612014.mp4"
MONTE = Path.home() / "workspace/booktok/voice-src/ig/18127423162918479.mp4"
MIXED = BASE / "test_v5" / "mixed-face.mp4"
PORT = 8157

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
        pg.wait_for_timeout(2500)
        for name, clip, times in [
            ("desk", DESK, [0.05, 2.05, 5, 12, 19, 25]),
            ("monte", MONTE, [0.05, 5, 22.05, 42, 60, 90, 110]),
            ("mixed", MIXED, [2.05, 4.05, 7.05, 9.05]),
        ]:
            pg.set_input_files("#file-input", str(clip))
            pg.wait_for_selector("#generate:not([disabled])", timeout=20000)
            print(f"\n{name}:")
            for t in times:
                feats = pg.evaluate("""async (t) => {
                  const v = document.querySelector('#video-el');
                  await new Promise((res) => {
                    v.onseeked = res; v.currentTime = t; setTimeout(res, 3000);
                  });
                  return window.CoverStudio.analyzeFrame(null);
                }""", t)
                print(f"  t={t:6.2f} bandLum={feats['bandLum']:6.1f} frameLum={feats['frameLum']:6.1f} "
                      f"accent={feats['accent']['hex'] if feats['accent'] else None} "
                      f"accentSat={feats['accentSat']:.2f} edgeBot={feats['edgeBottom']:.3f}")
        b.close()

if __name__ == "__main__":
    main()
