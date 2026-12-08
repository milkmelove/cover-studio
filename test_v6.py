#!/usr/bin/env python3
"""Cover Studio v6 (AUTO-BEST + face detection + approved fix treatment)
end-to-end verification. Serves the app locally, unit-tests the Classic
headline placement + treatment preference, runs full Auto generates on
both real clips, proves the face rule on a mixed clip, checks the 390px
phone layout, and saves the best covers (contact sheet built separately
by test_v6/contact_sheet.py).

Uses ~/workspace/booktok/render/venv.

v6 rules under test:
- Treatments: ONLY Classic / Matched / Desert. Fonts: ONLY the 4 picked.
- Classic IS the fix treatment (design-v5/fix_test.py, approved by Victor
  Dec 8, 2026 — "Those look better"): flat Anton, NO outline anywhere on
  the headline type, heavy gradient scrim (clear at top, ~84% black at
  bottom), red hit, Fjalla sub-line, centred, bottom-anchored.
- GRID-CROP RULE (Dec 8, 2026): Instagram's profile grid (and probably
  TikTok's) crops covers to 3:4, roughly y240-1680 on a 1080x1920 canvas.
  EVERY letter must sit between y260 and y1660, so the Classic block is
  bottom-anchored at 1650 (the fix renders' sub-line at ~y1760-1830
  would be cut in the grid). The scrim ramp anchors to the headline top
  so the type always sits on the full scrim and a face above stays clear.
- Auto-picker PREFERS Classic for the best cover. Another treatment only
  jumps it when CLEARLY better: Desert on a very dark frame (bandLum
  < 60), Matched on a very strongly coloured frame (accent sat >= 0.55).
- Headline goes where the face isn't: the Classic block is bottom-anchored
  at y=1650 and pushed below the lowest detected face (+40px).
- Face detection (v5) unchanged: face in the bottom band costs 30pts.

FONTS IN THE SANDBOX: the sandbox proxy cannot reach Google Fonts
(ERR_TUNNEL_CONNECTION_FAILED), so the app's <link> fails and canvas
measureText silently measures the fallback (DejaVu Sans) — which is why
the first v6 run shrank the Monte secret cover to 168px: the fallback
measures "MY SECRET TO" at 1496px vs real Anton's ~1035px. And
document.fonts.check() is UNRELIABLE here: it returns True even with
zero @font-face rules loaded. So this test serves the repo's own TTFs
(reel-covers/fonts/*.ttf) and injects local @font-face rules (test-only,
the product still uses Google Fonts), then proves the real font is in
use with a measureText width probe before any generate runs.
"""
import base64, functools, http.server, json, os, re, socketserver, sys, threading
from pathlib import Path

BASE = Path.home() / "workspace/booktok/reel-covers/cover-studio"
DESK = Path.home() / "workspace/booktok/voice-src/ig/18116601656612014.mp4"   # 30s desk clip
MONTE = Path.home() / "workspace/booktok/voice-src/ig/18127423162918479.mp4"  # 117s Monte Cristo
MIXED = BASE / "test_v5" / "mixed-face.mp4"  # 10s: 5s face high + 5s face low
OUT = BASE / "test_v6"
OUT.mkdir(exist_ok=True)

PORT = 8155
ALLOWED_TREATMENTS = {"classic", "matched", "desert"}
ALLOWED_FONTS = {"anton", "fjalla", "russo", "staatliches"}
BANNED = ["Big Number", "BIGNUMBER", "Split", "SPLIT", "Outline", "OUTLINE",
          "Duotone", "DUOTONE", "Minimal", "MINIMAL"]

def serve():
    # Serve the reel-covers/ parent, not cover-studio/ itself, so the
    # test can also reach /fonts/*.ttf (the repo's own TTFs) for the
    # local @font-face injection. App URL is /cover-studio/index.html.
    socketserver.TCPServer.allow_reuse_address = True
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(BASE.parent))
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd

# Local @font-face rules pointing at the repo's own TTFs — TEST ONLY.
# The product still loads Google Fonts; this only makes the sandbox
# renders use the real fonts (Google Fonts is unreachable here).
LOCAL_FONTS_CSS = """
@font-face { font-family: 'Anton'; src: url('/fonts/Anton.ttf') format('truetype'); font-weight: 400; }
@font-face { font-family: 'Fjalla One'; src: url('/fonts/FjallaOne.ttf') format('truetype'); font-weight: 400; }
@font-face { font-family: 'Russo One'; src: url('/fonts/RussoOne.ttf') format('truetype'); font-weight: 400; }
@font-face { font-family: 'Staatliches'; src: url('/fonts/Staatliches.ttf') format('truetype'); font-weight: 400; }
"""

def inject_local_fonts(pg):
    """Inject the local @font-face rules and wait until canvas measureText
    proves the real fonts are in use. Real Anton measures 'MY SECRET TO'
    at 100px as ~518px; the fallback (DejaVu Sans) measures 748px."""
    pg.add_style_tag(content=LOCAL_FONTS_CSS)
    pg.evaluate("""() => Promise.all([
      document.fonts.load('400 100px "Anton"'),
      document.fonts.load('400 100px "Fjalla One"'),
      document.fonts.load('400 100px "Russo One"'),
      document.fonts.load('400 100px "Staatliches"')])""")
    probe = """() => {
      const c = document.createElement('canvas').getContext('2d');
      function w(font, text) { c.font = '400 100px ' + font; return Math.round(c.measureText(text).width); }
      return { anton: w('"Anton", sans-serif', 'MY SECRET TO'),
               sans: w('sans-serif', 'MY SECRET TO'),
               fjalla: w('"Fjalla One", sans-serif', 'I READ THEM ALL'),
               russo: w('"Russo One", sans-serif', 'I READ THEM ALL'),
               staat: w('"Staatliches", sans-serif', 'I READ THEM ALL') };
    }"""
    for _ in range(20):
        m = pg.evaluate(probe)
        if m["anton"] < 600:
            return m
        pg.wait_for_timeout(1000)
    raise AssertionError(f"real Anton never loaded in the test browser (width probe): {m}")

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

    # --- Static code checks: no outline on the headline, banned treatments
    # not in the menu or the pick logic. (app.js legitimately mentions the
    # old treatments in history comments and uses String.split — so the
    # check targets the STYLES literal and rankTreatments, not raw text.)
    app_js = (BASE / "app.js").read_text()
    assert not re.search(r"\.strokeText\s*\(", app_js), "app.js calls strokeText — the fix treatment has NO outline"
    assert "strokeText" not in app_js, "app.js mentions strokeText"
    assert re.search(r'var STYLES = \["classic", "matched", "desert"\];', app_js), \
        "STYLES literal is not exactly classic/matched/desert"
    rank_src = re.search(r"function rankTreatments\(feats, headline, hitWord\) \{.*?\n  \}\n",
                         app_js, re.DOTALL).group(0)
    # The function has a comment explaining the fix ("no outline") — strip
    # comments so the check targets code, not prose.
    rank_code = re.sub(r"//.*", "", rank_src)
    for bad in ["Big Number", "Split", "Outline", "Duotone", "Minimal"]:
        assert bad.lower() not in rank_code.lower(), f"banned treatment {bad} in rankTreatments"
    assert "classicHeadlineTop" in app_js and "drawClassicScrim" in app_js and "drawLinesCentered" in app_js, \
        "v6 Classic helpers missing from app.js"
    print("STATIC: no strokeText call, STYLES restricted, rankTreatments clean, v6 helpers present — OK")

    with sync_playwright() as p:
        b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1280, "height": 900})
        # ERR_TUNNEL_CONNECTION_FAILED is the sandbox proxy failing to reach
        # Google Fonts — environmental, not an app bug. Record separately.
        pg.on("console", lambda m: errors.append("console." + m.type + ": " + m.text)
              if m.type == "error" and "ERR_TUNNEL_CONNECTION_FAILED" not in m.text else None)
        pg.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
        pg.goto(f"http://127.0.0.1:{PORT}/cover-studio/index.html")
        pg.wait_for_timeout(4000)
        # Real fonts first: inject the local @font-face rules (Google Fonts
        # is unreachable in the sandbox — see the module docstring).
        fonts_probe = inject_local_fonts(pg)
        print("FONTS (local @font-face, width probe):", fonts_probe)
        log["unit"]["fonts"] = fonts_probe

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

        # --- v6 constants ---
        consts = pg.evaluate("""() => ({ top: window.CoverStudio.CLASSIC_TOP,
          bottom: window.CoverStudio.CLASSIC_BOTTOM, maxw: window.CoverStudio.CLASSIC_MAXW,
          alpha: window.CoverStudio.CLASSIC_SCRIM_ALPHA })""")
        print("CLASSIC consts:", consts)
        assert consts == {"top": 920, "bottom": 1650, "maxw": 1050,
                          "alpha": 215 / 255}, f"CLASSIC constants wrong: {consts}"

        # --- Face library present + loads (vendored, no CDN) ---
        assert pg.evaluate("typeof Human === 'object' && typeof Human.Human === 'function'"), "Human UMD global missing"
        face_ok = pg.evaluate("window.CoverStudio.initFaceDetect()")
        backend = pg.evaluate("window.CoverStudio.faceBackend()")
        print("face lib loaded:", face_ok, "| backend:", backend)
        assert face_ok, "face detection failed to initialise"
        assert backend in ("webgl", "cpu"), f"unexpected backend: {backend}"
        log["face"]["backend"] = backend
        print("FACE: vendored human.js + blazeface model loaded — OK")

        # --- Unit: classicHeadlineTop with synthetic boxes ---
        def top_of(boxes, blockH):
            return pg.evaluate("(a) => window.CoverStudio.classicHeadlineTop(a[0], a[1])", [boxes, blockH])
        cases = [
            (None, 746, 904, "no faces (null) — bottom-anchored at 1650"),
            ([], 746, 904, "no faces (empty) — bottom-anchored at 1650"),
            ([{"x": 0.25, "y": 0.10, "w": 0.45, "h": 0.20}], 746, 904, "face high, bottom 0.30 — no push"),
            ([{"x": 0.25, "y": 0.30, "w": 0.45, "h": 0.33}], 746, 1250, "face bottom 0.63 — pushed to 1250"),
            ([{"x": 0.20, "y": 0.55, "w": 0.50, "h": 0.35}], 746, 1768, "face bottom 0.90 — pushed to 1768"),
            ([{"x": 0.25, "y": 0.10, "w": 0.45, "h": 0.20},
              {"x": 0.10, "y": 0.60, "w": 0.30, "h": 0.25}], 746, 1672, "two faces, second bottom 0.85 — pushed to 1672"),
        ]
        for boxes, blockH, want, label in cases:
            got = top_of(boxes, blockH)
            print(f"classicHeadlineTop [{label}]: {got}")
            assert got == want, f"{label}: top {got} != {want}"
        print("UNIT: classicHeadlineTop — OK")
        log["unit"]["classic_headline_top"] = "all 6 synthetic cases pass"

        # --- Unit: rankTreatments prefers Classic unless clearly beaten ---
        def rank(feats):
            return pg.evaluate("(f) => window.CoverStudio.rankTreatments(f, 'TEST', 'TEST').map(r => r.treatment)",
                               feats)
        rank_cases = [
            ({"bandLum": 160, "accent": {"hex": "#C04030", "sat": 0.35}, "accentSat": 0.35},
             ["classic", "matched", "desert"], "balanced frame — Classic first"),
            ({"bandLum": 45, "accent": None, "accentSat": 0},
             ["desert", "classic", "matched"], "near-black frame (bandLum 45) — Desert clearly wins"),
            ({"bandLum": 80, "accent": None, "accentSat": 0},
             ["classic", "desert", "matched"], "ordinary dark desk frame (bandLum 80) — Classic still first"),
            ({"bandLum": 160, "accent": {"hex": "#E02020", "sat": 0.70}, "accentSat": 0.70},
             ["matched", "classic", "desert"], "very strong colour — Matched clearly wins"),
            ({"bandLum": 120, "accent": {"hex": "#C04030", "sat": 0.35}, "accentSat": 0.35},
             ["classic", "desert", "matched"], "moderately dark — Classic still first, Desert second"),
            ({"bandLum": 160, "accent": None, "accentSat": 0},
             ["classic", "matched", "desert"], "no colour at all — Classic first"),
        ]
        for feats, want, label in rank_cases:
            got = rank(feats)
            print(f"rankTreatments [{label}]: {got}")
            assert got == want, f"{label}: ranking {got} != {want}"
            assert set(got) == ALLOWED_TREATMENTS, f"{label}: ranking is not exactly the 3 treatments: {got}"
        print("UNIT: rankTreatments Classic-preferred — OK")
        log["unit"]["rank_treatments"] = "all 5 preference cases pass"

        # --- Unit: faceBandPenalty with synthetic boxes (v5, unchanged) ---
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
        print("UNIT: faceBandPenalty — OK")
        log["unit"]["face_penalty"] = "all 7 synthetic cases pass"

        # --- Fonts: already proven by the width probe right after goto ---
        # (document.fonts.check() is unreliable in the sandbox — it returns
        # True with zero @font-face rules loaded — so the probe above, not
        # check(), is the assertion. Real Anton: 'MY SECRET TO' 100px =
        # ~518px; fallback = 748px.)
        print(f"FONTS: real Anton confirmed by width probe ({fonts_probe['anton']}px at 100px, fallback is {fonts_probe['sans']}px)")

        # --- Real generate runs ---
        def run(name, clip, headline, timeout=600000, scrim_check=True):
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
                    face: c.face, headTop: c.headTop, headBottom: c.headBottom })),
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
            for c in info["covers"]:
                assert c["faceChecked"], f"{name}: cover at {c['t']}s was not face-checked"
                assert c["treatment"] in ALLOWED_TREATMENTS, f"{name}: treatment {c['treatment']}"
                assert c["font"] in ALLOWED_FONTS, f"{name}: font {c['font']}"
                # GRID-CROP RULE: every letter between y260 and y1660, so
                # no type is cut in the 3:4 profile-grid crop.
                assert c["headTop"] is not None and c["headBottom"] is not None, \
                    f"{name}: cover at {c['t']}s has no headline geometry"
                assert c["headTop"] >= 260, \
                    f"{name}: headline starts at y={c['headTop']}, above the grid-safe top (260)"
                assert c["headBottom"] <= 1660, \
                    f"{name}: headline ends at y={c['headBottom']}, below the grid-safe bottom (1660)"
                print(f"  GRID {name} @{c['t']}s {c['treatment']}: type y {c['headTop']}..{c['headBottom']} — inside 260..1660")
            assert info["covers"][0]["faceInBand"] is False, \
                f"{name}: best cover has a face in the headline band: {info['covers'][0]['face']}"
            assert ("face clear above the type" in info["reason"] or
                    "no face in frame" in info["reason"]), f"{name}: reason has no face note: {info['reason']}"
            # v6: the BEST cover must be the fix treatment — Classic, Anton.
            assert info["covers"][0]["treatment"] == "classic", \
                f"{name}: best cover is {info['covers'][0]['treatment']}, not classic"
            assert info["covers"][0]["font"] == "anton", \
                f"{name}: best cover font is {info['covers'][0]['font']}, not anton"
            assert "Classic — flat type, heavy scrim" in info["reason"], \
                f"{name}: reason does not name the fix treatment: {info['reason']}"
            if name.startswith("desk"):
                assert info["bestT"] > 2.0, f"desk best frame is the title card at {info['bestT']}s"
            for a in info["alts"]:
                check_banned(a["label"], f"{name} alt label")
            if scrim_check:
                # Heavy-scrim proof, pixel-level: re-seek the video to the
                # best frame and compare the raw frame with the rendered
                # cover. Top (y=100) must be nearly unchanged (clear
                # scrim); bottom-left (30, 1850) must be much darker
                # (~84% black scrim), away from any text.
                scrim = pg.evaluate("""async () => {
                  const c = window.CoverStudio.state.covers[0];
                  const v = document.querySelector('#video-el');
                  await new Promise((res) => {
                    v.onseeked = res; v.currentTime = c.t;
                    setTimeout(res, 3000);
                  });
                  const raw = document.createElement('canvas');
                  raw.width = 1080; raw.height = 1920;
                  const rctx = raw.getContext('2d');
                  rctx.drawImage(v, 0, 0, 1080, 1920);
                  const cc = c.canvas.getContext('2d');
                  function lum(ctx, x, y) {
                    const d = ctx.getImageData(x, y, 1, 1).data;
                    return 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
                  }
                  return { topRaw: lum(rctx, 540, 100), topCover: lum(cc, 540, 100),
                           botRaw: lum(rctx, 30, 1850), botCover: lum(cc, 30, 1850) };
                }""")
                print(f"  SCRIM {name}: top raw {scrim['topRaw']:.0f} -> cover {scrim['topCover']:.0f} | "
                      f"bottom raw {scrim['botRaw']:.0f} -> cover {scrim['botCover']:.0f}")
                assert abs(scrim["topCover"] - scrim["topRaw"]) < 30, \
                    f"{name}: top of frame darkened by scrim (raw {scrim['topRaw']}, cover {scrim['topCover']})"
                assert scrim["botCover"] < scrim["botRaw"] * 0.45, \
                    f"{name}: bottom not heavily scrimmed (raw {scrim['botRaw']}, cover {scrim['botCover']})"
            else:
                scrim = None
            save_dataurl(info["bestSrc"], OUT / f"{name}-best.png")
            for i, a in enumerate(info["alts"]):
                save_dataurl(a["src"], OUT / f"{name}-alt{i+1}.png")
            log["runs"][name] = {"headline": headline, "reason": info["reason"], "scrim": scrim,
                                 "covers": [{k: c[k] for k in ("t", "score", "treatment", "font", "face", "faceCount", "faceInBand", "facePenalty", "headTop", "headBottom")} for c in info["covers"]],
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
        mixed = run("mixed-face", MIXED, "44 BOOKS. 14 WERE WORTH IT.", timeout=300000, scrim_check=False)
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
        ph.goto(f"http://127.0.0.1:{PORT}/cover-studio/index.html")
        ph.wait_for_timeout(2500)
        inject_local_fonts(ph)
        print("phone: real fonts injected — OK")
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
