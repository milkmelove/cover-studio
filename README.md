# Cover Studio — @.vicreads

Victor's own cover maker, like Sarita's Thumbnail Studio but in his system.
Import a video, type a headline, get 3 covers to pick from. Everything runs
in the browser — the video never leaves the device. No uploads, no accounts,
no cost.

Live: https://milkmelove.github.io/cover-studio/
Repo: https://github.com/milkmelove/cover-studio

## How to use it (3 steps)

1. **Import your video** — tap the drop zone and pick an MP4 or MOV from the
   camera roll, or drag one in on a laptop. Works on iPhone (Safari) and desktop.
2. **Your headline** — type it, tap a word to make it the red hit word
   (no tap = longest word wins), add a sub-line if you want one, pick a style:
   Auto (3 different looks), Classic, Matched, or Desert.
3. **Pick your cover** — tap a cover to download it as a 1080×1920 PNG, or
   "Download all 3". Each cover shows its score and why that frame won.

## The 3 treatments

- **Classic** — white Anton headline, red #D2202F hit word, dark scrim.
  His established system.
- **Matched** — accent colour sampled from that frame's own pixels, scrim
  darkness adapts to the frame's brightness. Falls back to red when the
  frame has no strong colour.
- **Desert** — his carousel palette (Ivory Smoke #F6F1EB type, Terracotta
  Blush #B57F6B hit, Desert Mocha #5A3E36 scrim). Only when the frame is dark
  enough to read; otherwise it renders Classic and says so.

## How a frame wins (scoring, 0–100)

Same rules as the CLI `cover_generator.py` in `../cover_generator.py`:

- **Sharpness 35%** — Laplacian variance; blurry frames lose.
- **Brightness 25%** — mean luminance; best at 70–190, falls off toward
  near-black and blown-out.
- **Contrast 20%** — luminance std-dev; flat frames lose.
- **Subject 20%** — centre-weighted edge density; a person talking to
  camera puts edges in the middle, not the borders.
- Scene-change frames get +3. Black / blown-out frames are cut to a tenth.
- The top 3 finalists must be at least 2 seconds apart.

Text always sits at the bottom of the safe band — clear of the top 250px,
bottom 300px, and right 200px (TikTok UI) — so faces stay clear above the
headline. Landscape clips are center-cropped to vertical, and the app says so.

## Files

- `index.html` — the page, drop zone, inputs, results.
- `app.js` — all logic: sampling, scoring, colour sampling, rendering, downloads.
- `styles.css` — dark #141414 / white / red #D2202F, Anton + Fjalla One.
- Fonts load from Google Fonts (the app's only network call).

## Deploy

Static site, GitHub Pages from `main` branch root. Push to `main` and the
live site updates in a minute or two.

## What it can't do yet (v2)

- **Inspo-image matching** — Sarita's version also matches frames to saved
  inspiration images. Would need a reference folder + similarity score.
- **Real face detection** — the subject score is a centre-edge proxy, not
  face detection. A sharp mid-blink frame can still win, which is why it
  returns 3 candidates to pick from.
- **Burned-in captions** — kept, not removed or avoided.
- **"Best moment" sense** — it scores image quality, not what he's saying.
