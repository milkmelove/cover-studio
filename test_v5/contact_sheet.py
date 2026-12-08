#!/usr/bin/env python3
"""Build test_v5/contact-sheet-v5.png: the 5 best covers from the v5 test
run, with the detected face boxes drawn on each (red rectangles) plus a
label line (run, treatment/font, frame time, face box).

Face boxes are re-captured cheaply: one detectFaces call per best cover
(seek to the cover's frame time, detect on a 320px canvas), rather than
re-running full generates. Cover coordinates: the clips are 720x1280 and
the covers are 1080x1920 with scale 1.5 and no crop, so a normalized box
(x, y, w, h) maps to (x*1080, y*1920, w*1080, h*1920).

Uses ~/workspace/booktok/render/venv.
"""
import functools, http.server, json, socketserver, threading
from pathlib import Path

BASE = Path.home() / "workspace/booktok/reel-covers/cover-studio"
OUT = BASE / "test_v5"
CLIPS = {
    "mixed-face": BASE / "test_v5" / "mixed-face.mp4",
    "desk-44": Path.home() / "workspace/booktok/voice-src/ig/18116601656612014.mp4",
    "desk-sleep": Path.home() / "workspace/booktok/voice-src/ig/18116601656612014.mp4",
    "monte-44": Path.home() / "workspace/booktok/voice-src/ig/18127423162918479.mp4",
    "monte-secret": Path.home() / "workspace/booktok/voice-src/ig/18127423162918479.mp4",
}
ORDER = ["mixed-face", "desk-44", "desk-sleep", "monte-44", "monte-secret"]
PORT = 8154

def serve():
    socketserver.TCPServer.allow_reuse_address = True
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(BASE))
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd

def main():
    from playwright.sync_api import sync_playwright
    from PIL import Image, ImageDraw, ImageFont
    results = json.loads((OUT / "results.json").read_text())
    runs = results["log"]["runs"]
    serve()
    boxes = {}
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1280, "height": 900})
        pg.goto(f"http://127.0.0.1:{PORT}/index.html")
        pg.wait_for_timeout(3000)
        assert pg.evaluate("window.CoverStudio.initFaceDetect()"), "face init failed"
        for name in ORDER:
            t = runs[name]["covers"][0]["t"]
            pg.set_input_files("#file-input", str(CLIPS[name]))
            pg.wait_for_selector("#generate:not([disabled])", timeout=20000)
            pg.evaluate(f"document.querySelector('#video-el').currentTime = {t}")
            pg.wait_for_timeout(900)
            faces = pg.evaluate("""async () => {
              const v = document.querySelector('#video-el');
              const c = document.createElement('canvas');
              c.width = 320; c.height = Math.round(320 * (v.videoHeight / v.videoWidth));
              c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
              return await window.CoverStudio.detectFaces(c, c.width, c.height);
            }""")
            boxes[name] = faces or []
            print(name, "t=", t, "faces:", faces)
        b.close()

    # Draw boxes on the saved best-cover PNGs and build the sheet.
    cell_w, cell_h, label_h = 360, 640, 64
    sheet = Image.new("RGB", (cell_w * 3, (cell_h + label_h) * 2), (20, 20, 20))
    draw = sheet.draw if hasattr(sheet, "draw") else None
    d = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 20)
        font_s = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 16)
    except Exception:
        font = ImageFont.load_default()
        font_s = font
    for idx, name in enumerate(ORDER):
        if idx >= 6:
            break
        col, row = idx % 3, idx // 3
        x0, y0 = col * cell_w, row * (cell_h + label_h)
        img = Image.open(OUT / f"{name}-best.png").convert("RGB").resize((cell_w, cell_h))
        sheet.paste(img, (x0, y0))
        dd = ImageDraw.Draw(sheet)
        for f in boxes[name]:
            bx, by = x0 + f["x"] * cell_w, y0 + f["y"] * cell_h
            bw, bh = f["w"] * cell_w, f["h"] * cell_h
            dd.rectangle([bx, by, bx + bw, by + bh], outline=(255, 40, 40), width=4)
        c = runs[name]["covers"][0]
        label = f"{name} · {c['treatment'].upper()} · {c['font'].upper()} · {c['t']}s"
        sub = f"score {c['score']} · faces {c['faceCount']} · in-band: {c['faceInBand']}"
        d.text((x0 + 8, y0 + cell_h + 6), label, fill=(255, 255, 255), font=font_s)
        d.text((x0 + 8, y0 + cell_h + 30), sub, fill=(180, 180, 180), font=font_s)
    sheet.save(OUT / "contact-sheet-v5.png")
    print("saved", OUT / "contact-sheet-v5.png", sheet.size)

if __name__ == "__main__":
    main()
