#!/usr/bin/env python3
"""Cover Studio v3 (AUTO-BEST) end-to-end verification.
Serves the app locally, unit-tests the auto-pick rules with synthetic
features, runs full Auto generates on both real clips + synthetic
landscape/bright clips, checks the 390px phone layout, and builds a
contact sheet of the best covers. Uses ~/workspace/booktok/render/venv.
"""
import base64, functools, http.server, json, os, socketserver, sys, threading
from pathlib import Path

BASE = Path.home() / "workspace/booktok/reel-covers/cover-studio"
DESK = Path.home() / "workspace/booktok/voice-src/ig/18116601656612014.mp4"   # 30s desk clip
MONTE = Path.home() / "workspace/booktok/voice-src/ig/18127423162918479.mp4"  # 117s Monte Cristo
LAND = BASE / "test_v3/landscape-test.mp4"   # synthetic 1280x720
BRIGHT = BASE / "test_v3/bright-test.mp4"    # synthetic washed-out bright
OUT = BASE / "test_v3"

PORT = 8138

def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(BASE))
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd

def save_dataurl(dataurl, path):
    assert dataurl.startswith("data:image/png;base64,"), path
    Path(path).write_bytes(base64.b64decode(dataurl.split(",", 1)[1]))

def main():
    from playwright.sync_api import sync_playwright
    serve()
    errors = []
    log = {"unit": {}, "runs": {}, "phone": {}}

    with sync_playwright() as p:
        b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1280, "height": 900})
        # ERR_TUNNEL_CONNECTION_FAILED is the sandbox proxy failing to reach
        # Google Fonts — environmental, not an app bug. Fonts demonstrably
        # load (document.fonts.check passes for all 8 + renders show the
        # real faces), so record tunnel errors separately and don't fail on them.
        pg.on("console", lambda m: errors.append("console." + m.type + ": " + m.text)
              if m.type == "error" and "ERR_TUNNEL_CONNECTION_FAILED" not in m.text else None)
        pg.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
        pg.goto(f"http://127.0.0.1:{PORT}/index.html")
        pg.wait_for_timeout(4000)

        # --- No pickers in the UI ---
        for sel in ["#font-picker", "#style-picker", "#subfont-picker", "#more-ideas", "#hit-chips", "#subline"]:
            assert pg.evaluate(f"!document.querySelector('{sel}')"), f"picker still present: {sel}"
        print("UI check: no font/style/layout pickers, no sub-line, no more-ideas — OK")

        # --- Fonts load ---
        for fam in ["Anton", "Fjalla One", "Russo One", "Staatliches", "Oswald", "Bebas Neue", "Barlow Condensed", "Teko"]:
            w = 700 if fam in ("Oswald", "Barlow Condensed") else (600 if fam == "Teko" else 400)
            ok = pg.evaluate(f"document.fonts.check('{w} 100px \"{fam}\"')")
            log["unit"].setdefault("fonts", {})[fam] = bool(ok)
            print("font", fam, "loaded" if ok else "NOT LOADED")
            assert ok, fam

        # --- Unit: rankTreatments reaches every treatment ---
        def rank(feats, headline="I READ IN MY SLEEP.", hit="SLEEP."):
            return pg.evaluate(
                "([f, h, hit]) => window.CoverStudio.rankTreatments(f, h, hit).map(r => r.treatment)",
                [feats, headline, hit])
        base_feats = {"bandLum": 160, "frameLum": 120, "accent": None, "accentSat": 0,
                      "edgeTop": 0.05, "edgeMid": 0.05, "edgeBottom": 0.05,
                      "contrastStd": 30, "subject": 0.4, "landscape": False}
        cases = [
            ("bignumber", dict(base_feats, bandLum=100), "44 BOOKS. 14 WERE WORTH IT.", "BOOKS."),
            ("split", dict(base_feats, landscape=True), "I READ IN MY SLEEP.", "SLEEP."),
            ("desert", dict(base_feats, bandLum=100), "I READ IN MY SLEEP.", "SLEEP."),
            ("matched", dict(base_feats, bandLum=160, accent={"hex": "#C05040", "sat": 0.5}, accentSat=0.5),
             "I READ IN MY SLEEP.", "SLEEP."),
            ("outline", dict(base_feats, bandLum=200, accent=None), "I READ IN MY SLEEP.", "SLEEP."),
            ("minimal", dict(base_feats, bandLum=160, edgeBottom=0.01, subject=0.7), "I READ IN MY SLEEP.", "SLEEP."),
            ("duotone", dict(base_feats, bandLum=160, contrastStd=60, edgeBottom=0.05, subject=0.4),
             "I READ IN MY SLEEP.", "SLEEP."),
            ("classic", dict(base_feats), "I READ IN MY SLEEP.", "SLEEP."),
        ]
        for want, feats, hl, hit in cases:
            got = rank(feats, hl, hit)
            print("rankTreatments ->", want, ":", got[0], "| full:", got)
            assert got[0] == want, f"expected {want} first, got {got[0]}"
            log["unit"].setdefault("treatments", {})[want] = got
        print("UNIT: all 8 treatments reachable — OK")

        # --- Unit: pickFont reaches many fonts ---
        font_wins = {}
        for treatment in ["classic", "matched", "desert", "outline", "duotone", "minimal", "bignumber", "split"]:
            for hl in ["WORTH IT.", "44 BOOKS. 14 WERE WORTH IT.", "MY SECRET TO READING SO MANY BOOKS IN ONE SITTING"]:
                r = pg.evaluate("([h, t]) => window.CoverStudio.pickFont(h, t)",
                                [hl, treatment])
                font_wins.setdefault(r["font"], []).append(f"{treatment}/{hl[:18]}")
        print("pickFont winners:", {k: len(v) for k, v in font_wins.items()})
        log["unit"]["font_wins"] = font_wins
        assert len(font_wins) >= 6, f"only {len(font_wins)} fonts ever win: {list(font_wins)}"
        print("UNIT: >=6 fonts win across the matrix — OK")

        # --- Unit: pickLayout ---
        def layout(feats, treatment="classic"):
            return pg.evaluate("([f, t]) => window.CoverStudio.pickLayout(f, t)", [feats, treatment])
        assert layout(dict(base_feats, edgeBottom=0.005, edgeTop=0.08, edgeMid=0.06))["layout"] == "bottom"
        assert layout(dict(base_feats, edgeTop=0.005, edgeBottom=0.09, edgeMid=0.07))["layout"] == "top"
        assert layout(dict(base_feats, edgeMid=0.005, edgeBottom=0.09, edgeTop=0.08))["layout"] == "center"
        assert layout(dict(base_feats), "split")["layout"] == "center"
        print("UNIT: pickLayout bottom/top/center/split — OK")

        # --- Real generate runs ---
        def run(name, clip, headline):
            pg.set_input_files("#file-input", str(clip))
            pg.wait_for_selector("#generate:not([disabled])", timeout=20000)
            pg.fill("#headline", headline)
            pg.click("#generate")
            pg.wait_for_selector("#step-results:not([hidden]) #best-cover img", timeout=300000)
            pg.wait_for_timeout(1200)
            info = pg.evaluate("""() => ({
                bestSrc: document.querySelector("#best-cover img").src,
                reason: document.querySelector("#reason-line").textContent,
                alts: Array.from(document.querySelectorAll(".alt-card")).map(c => ({
                    label: c.querySelector(".alt-style").textContent.trim(),
                    score: c.querySelector(".alt-score").textContent.trim(),
                    src: c.querySelector("img").src })) })""")
            assert info["bestSrc"].startswith("data:image/png"), "best cover missing"
            assert len(info["alts"]) == 2, f"expected 2 alternates, got {len(info['alts'])}"
            save_dataurl(info["bestSrc"], OUT / f"{name}-best.png")
            for i, a in enumerate(info["alts"]):
                save_dataurl(a["src"], OUT / f"{name}-alt{i+1}.png")
            log["runs"][name] = {"headline": headline, "reason": info["reason"],
                                 "alts": [a["label"] + " | " + a["score"] for a in info["alts"]]}
            print(f"\nRUN {name} [{headline}]")
            print("  BEST:", info["reason"])
            for a in info["alts"]:
                print("  ALT :", a["label"], "|", a["score"])
            return info

        run("desk-44", DESK, "44 BOOKS. 14 WERE WORTH IT.")
        run("desk-sleep", DESK, "I READ IN MY SLEEP.")
        run("monte-44", MONTE, "44 BOOKS. 14 WERE WORTH IT.")
        run("monte-secret", MONTE, "MY SECRET TO READING SO MANY BOOKS")
        land = run("land-sleep", LAND, "I READ IN MY SLEEP.")
        assert "Split" in land["reason"] or "SPLIT" in land["reason"], "landscape clip should pick Split: " + land["reason"]
        run("bright-sleep", BRIGHT, "I READ IN MY SLEEP.")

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
        ph.wait_for_selector("#step-results:not([hidden]) #best-cover img", timeout=180000)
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
