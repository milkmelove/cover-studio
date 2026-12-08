#!/usr/bin/env python3
"""Cover Studio v5 (AUTO-BEST + real face detection) end-to-end verification.
Serves the app locally, unit-tests the face-band penalty with synthetic
boxes, runs full Auto generates on both real clips, proves the face rule
on a mixed clip (first half face high, second half face shifted into the
headline band), checks the 390px phone layout, and builds a contact sheet
of the best covers with face boxes drawn on.

Uses ~/workspace/booktok/render/venv.

v5 rules under test:
- Treatments: ONLY Classic / Matched / Desert. Fonts: ONLY the 4 picked.
- Layout: headline bottom, always. Face clear above the type.
- Face detection (vladmandic/human, vendored): every sampled frame gets a
  face check; a face reaching into the bottom band (bottom > 0.62 of the
  frame height) costs the frame 30 points. No face = no penalty.
- If the face library/model fails to load, the app still works as v4
  (face check unavailable) — asserted NOT to happen here.
"""
import base64, functools, http.server, json, os, socketserver, sys, threading
from pathlib import Path

BASE = Path.home() / "workspace/booktok/reel-covers/cover-studio"
DESK = Path.home() / "workspace/booktok/voice-src/ig/18116601656612014.mp4"   # 30s desk clip
MONTE = Path.home() / "workspace/booktok/voice-src/ig/18127423162918479.mp4"  # 117s Monte Cristo
MIXED = BASE / "test_v5" / "mixed-face.mp4"  # 10s: 5s face high + 5s face low
OUT = BASE / "test_v5"
OUT.mkdir(exist_ok=True)

PORT = 8153
ALLOWED_TREATMENTS = {"classic", "matched", "desert"}
ALLOWED_FONTS = {"anton", "fjalla", "russo", "staatliches"}
BANNED = ["Big Number", "BIGNUMBER", "Split", "SPLIT", "Outline", "OUTLINE",
          "Duotone", "DUOTONE", "Minimal", "MINIMAL"]

def serve():
    socketserver.TCPServer.allow_reuse_address = True
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(BASE))
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd

def save_dataurl(dataurl, path):
    assert dataurl.startswith("data:image/png;base64,"), path
    Path(path).write_bytes(base64.b64decode(dataurl.split(",", 1)[1]))

def check_banned(text, where):
    bad = [b for b in BANNED if b.lower() in text.lower()]
    assert not bad, f"banned treatment in {where}: {bad} :: {text!r}"

def main():
    from playwright.sync_api import sync_playwright
    serve()
    errors = []
    log = {"unit": {}, "runs": {}, "phone": {}, "face": {}}

    with sync_playwright() as p:
        b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1280, "height": 900})
        # ERR_TUNNEL_CONNECTION_FAILED is the sandbox proxy failing to reach
        # Google Fonts — environmental, not an app bug. Record separately.
        pg.on("console", lambda m: errors.append("console." + m.type + ": " + m.text)
              if m.type == "error" and "ERR_TUNNEL_CONNECTION_FAILED" not in m.text else None)
        pg.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
        pg.goto(f"http://127.0.0.1:{PORT}/index.html")
        pg.wait_for_timeout(4000)

        # --- No pickers in the UI ---
        for sel in ["#font-picker", "#style-picker", "#subfont-picker", "#more-ideas", "#hit-chips", "#subline"]:
            assert pg.evaluate(f"!document.querySelector('{sel}')"), f"picker still present: {sel}"
        print("UI check: no font/style/layout pickers, no sub-line, no more-ideas — OK")

        # --- The restricted menu is the whole menu ---
        styles = pg.evaluate("window.CoverStudio.STYLES.slice()")
        layouts = pg.evaluate("window.CoverStudio.LAYOUTS.slice()")
        fonts = list(pg.evaluate("Object.keys(window.CoverStudio.FONTS)"))
        print("STYLES:", styles, "| LAYOUTS:", layouts, "| FONTS:", fonts)
        assert set(styles) == ALLOWED_TREATMENTS, f"STYLES not restricted: {styles}"
        assert layouts == ["bottom"], f"LAYOUTS not bottom-only: {layouts}"
        assert set(fonts) == ALLOWED_FONTS, f"FONTS not restricted: {fonts}"

        # --- Face library present + loads (vendored, no CDN) ---
        assert pg.evaluate("typeof Human === 'object' && typeof Human.Human === 'function'"), "Human UMD global missing"
        face_ok = pg.evaluate("window.CoverStudio.initFaceDetect()")
        backend = pg.evaluate("window.CoverStudio.faceBackend()")
        print("face lib loaded:", face_ok, "| backend:", backend)
        assert face_ok, "face detection failed to initialise"
        assert backend in ("webgl", "cpu"), f"unexpected backend: {backend}"
        log["face"]["backend"] = backend
        print("FACE: vendored human.js + blazeface model loaded — OK")

        # --- Unit: faceBandPenalty with synthetic boxes ---
        def penalty(boxes):
            return pg.evaluate("(boxes) => window.CoverStudio.faceBandPenalty(boxes)", boxes)
        cases = [
            ([{"x": 0.25, "y": 0.30, "w": 0.45, "h": 0.28}], 0, False, "face high, bottom 0.58"),
            ([{"x": 0.25, "y": 0.30, "w": 0.45, "h": 0.32}], 0, False, "face bottom exactly 0.62 (boundary)"),
            ([{"x": 0.25, "y": 0.30, "w": 0.45, "h": 0.33}], 30, True, "face bottom 0.63, just in band"),
            ([{"x": 0.20, "y": 0.55, "w": 0.50, "h": 0.35}], 30, True, "face low, bottom 0.90"),
            ([], 0, False, "no faces"),
            (None, 0, False, "null boxes"),
            ([{"x": 0.25, "y": 0.30, "w": 0.45, "h": 0.28},
              {"x": 0.10, "y": 0.60, "w": 0.30, "h": 0.25}], 30, True, "two faces, second one low"),
        ]
        for boxes, want_pen, want_band, label in cases:
            got = penalty(boxes)
            print(f"faceBandPenalty [{label}]: penalty={got['penalty']} inBand={got['inBand']}")
            assert got["penalty"] == want_pen, f"{label}: penalty {got['penalty']} != {want_pen}"
            assert got["inBand"] == want_band, f"{label}: inBand {got['inBand']} != {want_band}"
        # applyFaceCheck mutates a frame record correctly
        mut = pg.evaluate("""() => {
          const f = { total: 95 };
          window.CoverStudio.applyFaceCheck(f, [{x:0.2,y:0.55,w:0.5,h:0.35}]);
          const a = { total: f.total, inBand: f.faceInBand, pen: f.facePenalty, checked: f.faceChecked, count: f.faceCount };
          const g = { total: 88 };
          window.CoverStudio.applyFaceCheck(g, []);
          const h = { total: 90 };
          window.CoverStudio.applyFaceCheck(h, null);
          return { a, g: { total: g.total, checked: g.faceChecked, count: g.faceCount },
                   h: { total: h.total, checked: h.faceChecked } };
        }""")
        assert mut["a"] == {"total": 65, "inBand": True, "pen": 30, "checked": True, "count": 1}, f"applyFaceCheck low face: {mut['a']}"
        assert mut["g"] == {"total": 88, "checked": True, "count": 0}, f"applyFaceCheck no face: {mut['g']}"
        assert mut["h"] == {"total": 90, "checked": False}, f"applyFaceCheck null: {mut['h']}"
        print("UNIT: faceBandPenalty + applyFaceCheck — OK")
        log["unit"]["face_penalty"] = "all 7 synthetic cases + 3 applyFaceCheck cases pass"

        # --- Fonts load ---
        for fam in ["Anton", "Fjalla One", "Russo One", "Staatliches"]:
            ok = pg.evaluate(f"document.fonts.check('400 100px \"{fam}\"')")
            log["unit"].setdefault("fonts", {})[fam] = bool(ok)
            print("font", fam, "loaded" if ok else "NOT LOADED")
            assert ok, fam

        # --- Real generate runs ---
        def run(name, clip, headline, timeout=600000):
            pg.set_input_files("#file-input", str(clip))
            pg.wait_for_selector("#generate:not([disabled])", timeout=20000)
            pg.fill("#headline", headline)
            pg.click("#generate")
            pg.wait_for_selector("#step-results:not([hidden]) #best-cover img", timeout=timeout)
            pg.wait_for_timeout(1200)
            info = pg.evaluate("""() => ({
                bestSrc: document.querySelector("#best-cover img").src,
                bestT: window.CoverStudio.state.covers[0].t,
                reason: document.querySelector("#reason-line").textContent,
                note: document.querySelector("#results-note").textContent,
                covers: window.CoverStudio.state.covers.map(c => ({
                    t: c.t, score: c.score, treatment: c.treatment, font: c.font,
                    faceChecked: c.faceChecked, faceCount: c.faceCount,
                    faceInBand: c.faceInBand, facePenalty: c.facePenalty,
                    face: c.face })),
                frames: window.CoverStudio.state.frames.map(f => ({
                    t: f.t, total: f.total, faceChecked: f.faceChecked,
                    faceCount: f.faceCount, faceInBand: f.faceInBand,
                    facePenalty: f.facePenalty })),
                alts: Array.from(document.querySelectorAll(".alt-card")).map(c => ({
                    label: c.querySelector(".alt-style").textContent.trim(),
                    score: c.querySelector(".alt-score").textContent.trim(),
                    src: c.querySelector("img").src })) })""")
            assert info["bestSrc"].startswith("data:image/png"), "best cover missing"
            assert len(info["alts"]) == 2, f"expected 2 alternates, got {len(info['alts'])}"
            check_banned(info["reason"], f"{name} reason")
            assert "Headline bottom" in info["reason"], f"best cover is not bottom layout: {info['reason']}"
            assert "Face check was unavailable" not in info["note"], "face check failed during run"
            # Every cover's frame was face-checked, and the BEST cover must
            # be face-clear. Alternates are the next-best frames and may
            # carry the face penalty — that's why they're alternates.
            for c in info["covers"]:
                assert c["faceChecked"], f"{name}: cover at {c['t']}s was not face-checked"
                assert c["treatment"] in ALLOWED_TREATMENTS, f"{name}: treatment {c['treatment']}"
                assert c["font"] in ALLOWED_FONTS, f"{name}: font {c['font']}"
            assert info["covers"][0]["faceInBand"] is False, \
                f"{name}: best cover has a face in the headline band: {info['covers'][0]['face']}"
            # The reason line must say what the face check found.
            assert ("face clear above the type" in info["reason"] or
                    "no face in frame" in info["reason"]), f"{name}: reason has no face note: {info['reason']}"
            if name.startswith("desk"):
                assert info["bestT"] > 2.0, f"desk best frame is the title card at {info['bestT']}s"
            for a in info["alts"]:
                check_banned(a["label"], f"{name} alt label")
            save_dataurl(info["bestSrc"], OUT / f"{name}-best.png")
            for i, a in enumerate(info["alts"]):
                save_dataurl(a["src"], OUT / f"{name}-alt{i+1}.png")
            log["runs"][name] = {"headline": headline, "reason": info["reason"],
                                 "covers": [{k: c[k] for k in ("t", "score", "treatment", "font", "face", "faceCount", "faceInBand", "facePenalty")} for c in info["covers"]],
                                 "alts": [a["label"] + " | " + a["score"] for a in info["alts"]],
                                 "framesChecked": sum(1 for f in info["frames"] if f["faceChecked"]),
                                 "framesTotal": len(info["frames"]),
                                 "framesInBand": sum(1 for f in info["frames"] if f["faceInBand"])}
            print(f"\nRUN {name} [{headline}]")
            print("  BEST:", info["reason"])
            print("  faces: checked", log["runs"][name]["framesChecked"], "/", log["runs"][name]["framesTotal"],
                  "| in-band frames:", log["runs"][name]["framesInBand"])
            for a in info["alts"]:
                print("  ALT :", a["label"], "|", a["score"])
            return info

        # --- Mixed-face avoidance run FIRST (cheap, 10 frames) ---
        mixed = run("mixed-face", MIXED, "44 BOOKS. 14 WERE WORTH IT.", timeout=300000)
        # Best frame must come from the normal half (face high, t < 5s).
        assert mixed["bestT"] < 5.0, f"mixed: best frame {mixed['bestT']}s is in the low-face half"
        # The penalty must have fired on real video: at least one frame in
        # the low half (t >= 5) was flagged in-band with the 30pt penalty.
        low_half = [f for f in mixed["frames"] if f["t"] >= 5.0]
        flagged = [f for f in low_half if f["faceInBand"] and f["facePenalty"] == 30]
        print(f"MIXED: low-half frames: {len(low_half)}, flagged in-band: {len(flagged)}")
        assert len(flagged) >= 1, "mixed: face penalty never fired on the low-face half"
        log["runs"]["mixed-face"]["avoidance"] = {"bestT": mixed["bestT"], "lowHalfFlagged": len(flagged)}
        print("MIXED: best frame avoided the low-face half — OK")

        run("desk-44", DESK, "44 BOOKS. 14 WERE WORTH IT.")
        run("desk-sleep", DESK, "I READ IN MY SLEEP.")
        run("monte-44", MONTE, "44 BOOKS. 14 WERE WORTH IT.")
        run("monte-secret", MONTE, "MY SECRET TO READING SO MANY BOOKS")

        # --- Swap test (on the last run's page state) ---
        before = pg.evaluate("document.querySelector('#reason-line').textContent")
        before_src = pg.evaluate("document.querySelector('#best-cover img').src")
        pg.click(".alt-card .btn-primary")  # first "Use this one"
        pg.wait_for_timeout(800)
        after = pg.evaluate("document.querySelector('#reason-line').textContent")
        after_src = pg.evaluate("document.querySelector('#best-cover img').src")
        print("\nSWAP: reason changed:", before != after, "| image changed:", before_src != after_src)
        assert before_src != after_src, "swap did not change the best cover"
        log["runs"]["swap"] = {"before": before, "after": after}

        # --- Phone layout 390px ---
        ph = b.new_page(viewport={"width": 390, "height": 844})
        ph.on("pageerror", lambda e: errors.append("phone pageerror: " + str(e)))
        ph.goto(f"http://127.0.0.1:{PORT}/index.html")
        ph.wait_for_timeout(2500)
        overflow = ph.evaluate("document.documentElement.scrollWidth")
        log["phone"]["scrollWidth"] = overflow
        print("phone scrollWidth:", overflow, "(viewport 390)")
        assert overflow <= 390, f"horizontal overflow at 390px: {overflow}"
        ph.set_input_files("#file-input", str(DESK))
        ph.wait_for_selector("#generate:not([disabled])", timeout=20000)
        ph.click("#generate")
        ph.wait_for_selector("#step-results:not([hidden]) #best-cover img", timeout=300000)
        ph.wait_for_timeout(1000)
        ph.screenshot(path=str(OUT / "phone-390.png"), full_page=True)
        print("phone generate works, screenshot saved")
        b.close()

    print("\nJS errors:", errors if errors else "none")
    (OUT / "results.json").write_text(json.dumps({"log": log, "errors": errors}, indent=2))
    if errors:
        print("FAIL: JS errors present")
        sys.exit(1)
    print("ALL TESTS PASSED")

if __name__ == "__main__":
    main()
