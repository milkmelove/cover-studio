#!/usr/bin/env python3
"""Cover Studio v4 (AUTO-BEST, restricted menu) end-to-end verification.
Serves the app locally, unit-tests the auto-pick rules with synthetic
features, runs full Auto generates on both real clips, checks the 390px
phone layout, and builds a contact sheet of the best covers.
Uses ~/workspace/booktok/render/venv.

v4 rules under test:
- Treatments: ONLY Classic / Matched / Desert. Nothing else can be picked.
- Fonts: ONLY Anton / Fjalla One / Russo One / Staatliches.
- Layout: headline bottom, always. Face clear above the type.
- Frame scoring: same weights as v3, plus a bottom-band cleanliness
  penalty (up to -5) so the headline doesn't sit on burned-in captions.
"""
import base64, functools, http.server, json, os, socketserver, sys, threading
from pathlib import Path

BASE = Path.home() / "workspace/booktok/reel-covers/cover-studio"
DESK = Path.home() / "workspace/booktok/voice-src/ig/18116601656612014.mp4"   # 30s desk clip
MONTE = Path.home() / "workspace/booktok/voice-src/ig/18127423162918479.mp4"  # 117s Monte Cristo
OUT = BASE / "test_v4"
OUT.mkdir(exist_ok=True)

PORT = 8143
ALLOWED_TREATMENTS = {"classic", "matched", "desert"}
ALLOWED_FONTS = {"anton", "fjalla", "russo", "staatliches"}
BANNED = ["Big Number", "BIGNUMBER", "Split", "SPLIT", "Outline", "OUTLINE",
          "Duotone", "DUOTONE", "Minimal", "MINIMAL"]

def serve():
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
    log = {"unit": {}, "runs": {}, "phone": {}}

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

        # --- Fonts load ---
        for fam in ["Anton", "Fjalla One", "Russo One", "Staatliches"]:
            ok = pg.evaluate(f"document.fonts.check('400 100px \"{fam}\"')")
            log["unit"].setdefault("fonts", {})[fam] = bool(ok)
            print("font", fam, "loaded" if ok else "NOT LOADED")
            assert ok, fam

        # --- Unit: rankTreatments only ever returns the 3 ---
        def rank(feats, headline="I READ IN MY SLEEP.", hit="SLEEP."):
            return pg.evaluate(
                "([f, h, hit]) => window.CoverStudio.rankTreatments(f, h, hit).map(r => r.treatment)",
                [feats, headline, hit])
        base_feats = {"bandLum": 160, "frameLum": 120, "accent": None, "accentSat": 0,
                      "edgeTop": 0.05, "edgeMid": 0.05, "edgeBottom": 0.05,
                      "contrastStd": 30, "subject": 0.4, "landscape": False}
        cases = [
            ("desert", dict(base_feats, bandLum=100), "I READ IN MY SLEEP.", "SLEEP."),
            ("matched", dict(base_feats, bandLum=160, accent={"hex": "#C05040", "sat": 0.5}, accentSat=0.5),
             "I READ IN MY SLEEP.", "SLEEP."),
            ("classic", dict(base_feats), "I READ IN MY SLEEP.", "SLEEP."),
            ("classic", dict(base_feats, landscape=True), "I READ IN MY SLEEP.", "SLEEP."),
            ("desert", dict(base_feats, bandLum=100), "44 BOOKS. 14 WERE WORTH IT.", "BOOKS."),
            ("classic", dict(base_feats, bandLum=200), "I READ IN MY SLEEP.", "SLEEP."),
            ("classic", dict(base_feats, bandLum=160, contrastStd=60, edgeBottom=0.01, subject=0.7),
             "I READ IN MY SLEEP.", "SLEEP."),
        ]
        for want, feats, hl, hit in cases:
            got = rank(feats, hl, hit)
            print("rankTreatments ->", want, ":", got[0], "| full:", got)
            assert got[0] == want, f"expected {want} first, got {got[0]}"
            assert set(got) <= ALLOWED_TREATMENTS, f"ranking leaks a banned treatment: {got}"
            log["unit"].setdefault("treatments", {})[want] = got
        print("UNIT: only Classic/Matched/Desert ever ranked — OK")

        # --- Unit: pickFont only wins with the 4 picked fonts ---
        font_wins = {}
        for treatment in ["classic", "matched", "desert"]:
            for hl in ["WORTH IT.", "44 BOOKS. 14 WERE WORTH IT.", "MY SECRET TO READING SO MANY BOOKS IN ONE SITTING"]:
                r = pg.evaluate("([h, t]) => window.CoverStudio.pickFont(h, t)", [hl, treatment])
                assert r["font"] in ALLOWED_FONTS, f"pickFont returned {r['font']}"
                font_wins.setdefault(r["font"], []).append(f"{treatment}/{hl[:18]}")
        print("pickFont winners:", {k: len(v) for k, v in font_wins.items()})
        log["unit"]["font_wins"] = font_wins

        # --- Unit: pickLayout is always bottom ---
        def layout(feats, treatment="classic"):
            return pg.evaluate("([f, t]) => window.CoverStudio.pickLayout(f, t)", [feats, treatment])
        for feats, t in [(dict(base_feats, edgeBottom=0.005, edgeTop=0.08, edgeMid=0.06), "classic"),
                         (dict(base_feats, edgeTop=0.005, edgeBottom=0.09, edgeMid=0.07), "matched"),
                         (dict(base_feats, edgeMid=0.005, edgeBottom=0.09, edgeTop=0.08), "desert")]:
            got = layout(feats, t)
            assert got["layout"] == "bottom", f"pickLayout returned {got}"
        print("UNIT: pickLayout always bottom — OK")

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
                bestT: window.CoverStudio.state.covers[0].t,
                reason: document.querySelector("#reason-line").textContent,
                alts: Array.from(document.querySelectorAll(".alt-card")).map(c => ({
                    label: c.querySelector(".alt-style").textContent.trim(),
                    score: c.querySelector(".alt-score").textContent.trim(),
                    src: c.querySelector("img").src })) })""")
            assert info["bestSrc"].startswith("data:image/png"), "best cover missing"
            assert len(info["alts"]) == 2, f"expected 2 alternates, got {len(info['alts'])}"
            check_banned(info["reason"], f"{name} reason")
            assert "Headline bottom" in info["reason"], f"best cover is not bottom layout: {info['reason']}"
            if name.startswith("desk"):
                # The desk clip opens with a big burned-in title card in the
                # first ~2s — it must never win the best frame.
                assert info["bestT"] > 2.0, f"desk best frame is the title card at {info['bestT']}s"
            for a in info["alts"]:
                check_banned(a["label"], f"{name} alt label")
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
