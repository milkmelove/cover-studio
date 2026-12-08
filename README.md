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

The 8 fonts, 8 treatments and 3 layouts are the app's **internal menu** —
it chooses from them, Victor never picks. (Never Archivo Black or
Alfa Slab One — Victor rejected those Dec 8, 2026.)

**Frame** — same scoring as the CLI `cover_generator.py` in
`../cover_generator.py`: sharpness 35%, brightness 25%, contrast 20%,
subject 20%; scene-change frames +3; black/blown-out frames cut to a tenth;
finalists at least 2 seconds apart. Best frame wins; the next two become
the alternates (different frame, different treatment).

**Treatment** — priority rules, driven by the frame itself:
- Headline leads with a number + mid/dark band → **Big Number** (stat goes giant).
- Wide clip → **Split** (frame left, solid type panel right).
- Dark band → **Desert** (his carousel palette).
- Strong colour in the frame → **Matched** (accent pulled from the pixels).
- Bright, busy band behind the type → **Outline** (white type, hard black
  outline, no scrim — Jade-style captions, his manly version).
- Clean frame + clear space at the bottom → **Minimal** (small, no scrim).
- Flat colour + strong light and shade → **Duotone** (frame graded to two
  tones from its own palette).
- Otherwise **Classic** (white Anton, red #D2202F hit, dark scrim).

**Font** — every font is measured against the headline (how big it fits in
3 lines or fewer) plus a small affinity bonus for the treatment and the
headline's shape; biggest honest score wins. Fonts: Anton, Fjalla One,
Russo One, Staatliches, Oswald, Bebas Neue, Barlow Condensed, Teko —
all Google Fonts, OFL, free including commercial.

**Layout** — the headline goes in the band (top / centre / bottom) with the
least edge density, i.e. the most empty space. Bottom is preferred on
near-ties, so the face stays clear above the type. Split always centres
the type in its panel.

Text always sits inside the safe band — clear of the top 250px, bottom
300px, and right 200px (TikTok UI) — so faces stay clear above the
headline. Landscape clips are center-cropped to vertical, and the app says
so — unless it picks Split, which keeps the frame whole.

## Files

- `index.html` — the page, drop zone, one headline input, results.
- `app.js` — all logic: sampling, scoring, colour sampling, auto-pick
  rules (treatment / font / layout), rendering, downloads, swap.
- `styles.css` — dark #141414 / white / red #D2202F, Anton + Fjalla One.
- Fonts load from Google Fonts (the app's only network call).
- `test_v3.py` — end-to-end verification (Playwright): unit-tests the
  auto-pick rules with synthetic features, runs full generates on both
  real demo clips + synthetic landscape/bright clips, checks the 390px
  phone layout, builds `test_v3/contact-sheet-v3.png`.

## Deploy

Static site, GitHub Pages from `main` branch root. Push to `main` and the
live site updates in a minute or two. Verify with `curl -I` (200) and a
sha256 hash match against the tested files.

## What it can't do yet

- **Inspo-image matching** — Sarita's version also matches frames to saved
  inspiration images. Would need a reference folder + similarity score.
- **Real face detection** — the subject score is a centre-edge proxy, not
  face detection. A sharp mid-blink frame can still win, which is why it
  returns alternates to swap to.
- **Burned-in captions** — kept, not removed or avoided.
- **"Best moment" sense** — it scores image quality, not what he's saying.
