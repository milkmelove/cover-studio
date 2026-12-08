# Cover Studio — @.vicreads

Victor's own cover maker, like Sarita's Thumbnail Studio but in his system.
Drop in a video, type a headline, get your best cover. The app picks the
frame, the style, the font and where the headline sits — no choices to make.
Everything runs in the browser — the video never leaves the device.
No uploads, no accounts, no cost.

Live: https://milkmelove.github.io/cover-studio/
Repo: https://github.com/milkmelove/cover-studio

## How to use it (2 steps)

1. **Import your video** — tap the drop zone and pick an MP4 or MOV from the
   camera roll, or drag one in on a laptop. Works on iPhone (Safari) and desktop.
2. **Your headline** — type it. That's the only input (the app can't know
   what the video is about). Hit **Make my cover**.

You get **one best cover, large**, with a line underneath explaining the
pick ("Frame at 42.0s scored 99.5/100 — sharp, well exposed. Dark frame —
the Desert palette reads clean here. Fjalla One fits it biggest. Headline
bottom — the face stays clear above the type."), plus **2 alternates**
below with a "Use this one" button to swap. Download the best, or
"Download all 3". Every cover is a 1080×1920 PNG.

## How the app picks (AUTO-BEST)

The 4 fonts, 3 treatments and 1 layout are the app's **internal menu** —
it chooses from them, Victor never picks. (Never Archivo Black or
Alfa Slab One — Victor rejected those Dec 8, 2026.)

**v4 — restricted menu (Dec 8, 2026):** Victor said the v3 covers were
terrible and the v1/v2 ones were way better — the giant stat over his
face, the half-black panel with clipped text, the washed-out type on
bright frames. So the auto-picker now chooses ONLY from the three
treatments he liked: Classic, Matched, Desert. The five extra v3
treatments are gone from the app entirely, and the font menu is back to
his picked system (Anton, Fjalla One, Russo One, Staatliches).

**v5 — real face detection (Dec 8, 2026):** the app now knows where his
face actually is, instead of the centre-subject proxy. `vladmandic/human`
3.3.6 is **vendored** in `vendor/human.js` with the BlazeFace model in
`models/` (`blazeface.json` + `blazeface.bin`) — no CDN, no API key, all
inference on-device, video still never uploads. Only face *detection*
runs (mesh / iris / emotion / body / hand / gesture all disabled), so
BlazeFace is the only model that loads (~620KB). The headline always
sits at the bottom, so a face that reaches into the bottom band (face
bottom below 62% of the frame height) costs the frame **30 points** —
the best cover is face-clear. Frames with no face keep their score (a
book held up with no visible face is still usable). If the library or
model fails to load, the app keeps working exactly as v4 did and says so
on the results. The reason line now says what the face check found
("face clear above the type" / "no face in frame").

**Frame** — same scoring as the CLI `cover_generator.py` in
`../cover_generator.py`: sharpness 35%, brightness 25%, contrast 20%,
subject 20%; scene-change frames +3; black/blown-out frames cut to a tenth;
finalists at least 2 seconds apart. Frames whose bottom band is busy
(burned-in captions live there) lose up to 5 points, so the headline
doesn't sit on top of caption text. Frames whose mid band is text-heavy
(big burned-in title cards — the desk clip opens with one) lose up to
12 points. **Plus the v5 face rule above.** Best frame wins; the next two become
the alternates (different frame, different treatment).

**Treatment** — priority rules, driven by the frame itself:
- Dark band → **Desert** (his carousel palette).
- Strong colour in the frame → **Matched** (accent pulled from the pixels).
- Otherwise **Classic** (white Anton, red #D2202F hit, dark scrim).

**Font** — every font is measured against the headline (how big it fits in
3 lines or fewer) plus a small affinity bonus for the treatment; biggest
honest score wins. Fonts: Anton, Fjalla One, Russo One, Staatliches —
all Google Fonts, OFL, free including commercial.

**Layout** — headline bottom, always, with a dark scrim. Face stays
clear above the type — his v1/v2 system.

Text always sits inside the safe band — clear of the top 250px, bottom
300px, and right 200px (TikTok UI) — so faces stay clear above the
headline. Landscape clips are center-cropped to vertical, and the app says
so.

## Files

- `index.html` — the page, drop zone, one headline input, results.
- `app.js` — all logic: sampling, scoring, face detection, colour sampling,
  auto-pick rules (treatment / font / layout), rendering, downloads, swap.
- `styles.css` — dark #141414 / white / red #D2202F, Anton + Fjalla One.
- `vendor/human.js` — vladmandic/human 3.3.6 (MIT), vendored; the UMD
  build, exposes the `Human` namespace (`Human.Human` is the class).
- `models/blazeface.json` + `models/blazeface.bin` — the only model the
  app loads (face detection). No other human models are vendored.
- Fonts load from Google Fonts (the app's only network call besides the
  vendored files, which are same-origin).
- `test_v5.py` — end-to-end verification (Playwright): unit-tests the
  face-band penalty with synthetic boxes, runs full generates on both
  real demo clips, proves the face rule on a mixed clip (first half face
  high, second half face shifted into the headline band — the best frame
  must come from the first half), checks the 390px phone layout, builds
  `test_v5/contact-sheet-v5.png` with face boxes drawn on the best covers.
  Note: face detection runs ~1.8s/frame in headless Chromium (SwiftShader
  software WebGL); on a real phone with a GPU it's ~20ms/frame. The full
  test suite takes ~10 minutes for that reason.
- `test_v5/mixed-face.mp4` — synthetic avoidance clip: 5s of the desk clip
  + 5s of the same footage shifted down 500px so the face sits in the
  headline band (face stays upright, so BlazeFace still finds it).

## Deploy

Static site, GitHub Pages from `main` branch root. Push to `main` and the
live site updates in a minute or two. Verify with `curl -I` (200) and a
sha256 hash match against the tested files.

## What it can't do yet

- **Inspo-image matching** — Sarita's version also matches frames to saved
  inspiration images. Would need a reference folder + similarity score.
- **Burned-in captions** — kept, not removed or avoided (the face + band
  penalties steer the pick away from the worst frames, but the text
  stays in frame).
- **"Best moment" sense** — it scores image quality, not what he's saying.
