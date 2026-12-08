/* Cover Studio v3 — AUTO-BEST — @.vicreads
 *
 * Client-side only. The video never leaves the device: frames are sampled
 * from a <video> element, scored on canvas, and covers are rendered on
 * canvas at 1080x1920. No uploads, no server, no cost.
 *
 * Flow: drop in a video, type a headline (the only input). The app does
 * everything else — it picks the best frame, the best treatment, the best
 * headline font and the best layout, using real rules driven by the frame
 * itself. One best cover, large, with a line explaining the pick; two
 * auto-picked alternates below to swap to. Nothing requires a choice.
 *
 * Frame scoring mirrors the CLI cover_generator.py (same weights, same rules):
 *   sharpness  35%  Laplacian variance — blurry frames lose.
 *   brightness 25%  Mean luminance; best 70-190, falls off outside.
 *   contrast   20%  Luminance std-dev — flat frames lose.
 *   subject    20%  Centre-weighted edge density.
 *   Scene-change frames +3. Black / blown-out frames x0.1.
 *   Finalists must be >= 2s apart.
 *
 * The internal menu the app chooses from (never a picker):
 *   Treatments — Classic / Matched / Desert / Outline / Duotone /
 *                Minimal / Big Number / Split.
 *   Headline fonts (all Google Fonts, OFL) — Anton, Fjalla One, Russo One,
 *                Staatliches, Oswald, Bebas Neue, Barlow Condensed, Teko.
 *                (Never Archivo Black or Alfa Slab One — Victor rejected
 *                those Dec 8, 2026.)
 *   Layouts — headline top / bottom / centre.
 *
 * Auto-pick rules (all driven by the frame + headline, logged in the
 * reasoning line):
 *   Treatment — stat headline + mid/dark band → Big Number; wide clip →
 *     Split; dark band → Desert; strong colour in the frame → Matched;
 *     bright busy band → Outline; clean frame + clear space at the
 *     bottom → Minimal; flat colour + strong light/shade → Duotone;
 *     otherwise Classic.
 *   Font — each font is measured against the headline (how big it fits
 *     in 3 lines or fewer) plus a small affinity bonus for the treatment
 *     and the headline's shape; biggest honest score wins.
 *   Layout — the headline goes in the band (top / centre / bottom) with
 *     the least edge density, i.e. the most empty space; bottom is
 *     preferred on near-ties (face stays clear above the type).
 */

(function () {
  "use strict";

  var W = 1080, H = 1920;
  var WHITE = "#F5F5F5";
  var RED = "#D2202F";
  var IVORY = "#F6F1EB";
  var TERRACOTTA = "#B57F6B";
  var MOCHA = "#5A3E36";
  var PANEL = "#141414";
  var PAD_L = 72;
  var TEXT_RIGHT = W - 200;          // 880 — nothing past here (TikTok rail)
  var TEXT_W = TEXT_RIGHT - PAD_L;   // 808
  var BAND_TOP = 300, BAND_BOTTOM = 1620;
  var W_SHARP = 0.35, W_BRIGHT = 0.25, W_CONTRAST = 0.20, W_SUBJECT = 0.20;
  var SCENE_BONUS = 3.0;
  var MIN_GAP_S = 2.0;
  var SAMPLE_W = 320;                // analysis width
  var MAX_FRAMES = 120;
  var N_COVERS = 3;                  // 1 best + 2 alternates

  /* ---------- Fonts (all Google Fonts, OFL, free incl. commercial) ---------- */
  var FONTS = {
    anton:       { label: "Anton",            family: "Anton",            weight: 400, fallback: '"Arial Black", sans-serif' },
    fjalla:      { label: "Fjalla One",       family: "Fjalla One",       weight: 400, fallback: '"Arial Narrow", sans-serif' },
    russo:       { label: "Russo One",        family: "Russo One",        weight: 400, fallback: '"Arial Black", sans-serif' },
    staatliches: { label: "Staatliches",      family: "Staatliches",      weight: 400, fallback: '"Arial Black", sans-serif' },
    oswald:      { label: "Oswald",           family: "Oswald",           weight: 700, fallback: '"Arial Narrow", sans-serif' },
    bebas:       { label: "Bebas Neue",       family: "Bebas Neue",       weight: 400, fallback: '"Arial Narrow", sans-serif' },
    barlow:      { label: "Barlow Condensed", family: "Barlow Condensed", weight: 700, fallback: '"Arial Narrow", sans-serif' },
    teko:        { label: "Teko",             family: "Teko",             weight: 600, fallback: '"Arial Narrow", sans-serif' }
  };
  var FONT_IDS = Object.keys(FONTS);
  var SUB_FONTS = {
    fjalla: { family: "Fjalla One",       weight: 400, fallback: '"Arial Narrow", sans-serif' },
    barlow: { family: "Barlow Condensed", weight: 600, fallback: '"Arial Narrow", sans-serif' }
  };
  function fontStr(id, size, isSub) {
    var def = isSub ? SUB_FONTS[id] : FONTS[id];
    if (!def) def = isSub ? SUB_FONTS.fjalla : FONTS.anton;
    return def.weight + " " + size + 'px "' + def.family + '", ' + def.fallback;
  }

  var STYLES = ["classic", "matched", "desert", "outline", "duotone", "minimal", "bignumber", "split"];
  var STYLE_LABELS = {
    classic: "Classic", matched: "Matched", desert: "Desert", outline: "Outline",
    duotone: "Duotone", minimal: "Minimal", bignumber: "Big Number", split: "Split"
  };
  var LAYOUTS = ["bottom", "center", "top"];

  var state = {
    file: null, videoURL: null, duration: 0, vw: 0, vh: 0, landscape: false,
    headline: "", hit: null,
    frames: [], finalists: [], covers: []   // covers: {canvas, t, score, reason, treatment, font, layout, accent, note, reasonLine}
  };

  /* ---------- DOM ---------- */
  function $(id) { return document.getElementById(id); }
  var dropzone = $("dropzone"), fileInput = $("file-input"),
      videoPreview = $("video-preview"), videoEl = $("video-el"),
      videoMeta = $("video-meta"), videoNote = $("video-note"),
      headlineInput = $("headline"),
      generateBtn = $("generate"), progressBox = $("progress"),
      progressFill = $("progress-fill"), progressText = $("progress-text"),
      errorBox = $("error"), resultsSection = $("step-results"),
      resultsNote = $("results-note"), bestCoverEl = $("best-cover"),
      reasonLineEl = $("reason-line"), downloadBestBtn = $("download-best"),
      altsEl = $("alts"), downloadAllBtn = $("download-all"),
      startOverBtn = $("start-over");

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.hidden = false;
  }
  function clearError() { errorBox.hidden = true; errorBox.textContent = ""; }
  function setProgress(pct, text) {
    progressBox.hidden = false;
    progressFill.style.width = Math.max(0, Math.min(100, pct)) + "%";
    progressText.textContent = text;
  }
  function hideProgress() { progressBox.hidden = true; }

  /* ---------- Headline / hit word (auto: longest word) ---------- */
  function wordsOf(text) {
    return text.split(/\s+/).map(function (w) { return w.replace(/^[“"‘'([{]+|[”"’'\]})]+$/g, ""); })
      .filter(function (w) { return w.length > 0; });
  }
  function cleanWord(w) { return w.replace(/[^A-Za-z0-9’'-]/g, ""); }
  function autoHit(text) {
    var ws = wordsOf(text).map(cleanWord).filter(Boolean);
    if (!ws.length) return "";
    return ws.reduce(function (a, b) { return b.length > a.length ? b : a; });
  }
  headlineInput.addEventListener("input", function () {
    state.headline = headlineInput.value.trim();
  });

  /* ---------- Video import ---------- */
  function fmtDuration(s) {
    var m = Math.floor(s / 60), sec = Math.round(s % 60);
    return m + ":" + (sec < 10 ? "0" : "") + sec;
  }
  function loadVideo(file) {
    clearError();
    if (!file || file.type.indexOf("video/") !== 0) {
      showError("That doesn't look like a video. Pick an MP4 or MOV from your camera roll.");
      return;
    }
    if (state.videoURL) URL.revokeObjectURL(state.videoURL);
    state.file = file;
    state.videoURL = URL.createObjectURL(file);
    videoEl.src = state.videoURL;
    videoEl.load();
    videoEl.onloadedmetadata = function () {
      state.duration = videoEl.duration || 0;
      state.vw = videoEl.videoWidth || 0;
      state.vh = videoEl.videoHeight || 0;
      state.landscape = state.vw > state.vh;
      if (!state.duration || !isFinite(state.duration) || state.duration <= 0) {
        showError("Couldn't read that video. Try an MP4 or MOV straight from your camera roll.");
        generateBtn.disabled = true;
        return;
      }
      videoPreview.hidden = false;
      dropzone.style.display = "none";
      videoMeta.textContent = file.name + " · " + fmtDuration(state.duration) +
        " · " + state.vw + "×" + state.vh;
      if (state.landscape) {
        videoNote.hidden = false;
        videoNote.textContent = "Landscape clip — the app may pick Split to keep the frame whole.";
      } else {
        videoNote.hidden = true;
      }
      generateBtn.disabled = false;
      resultsSection.hidden = true;
      bestCoverEl.innerHTML = "";
      altsEl.innerHTML = "";
      state.covers = [];
    };
    videoEl.onerror = function () {
      showError("Couldn't play that video in this browser. Try an MP4 or MOV from your camera roll.");
      generateBtn.disabled = true;
    };
  }
  dropzone.addEventListener("click", function () { fileInput.click(); });
  dropzone.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener("change", function () {
    if (fileInput.files && fileInput.files[0]) loadVideo(fileInput.files[0]);
    fileInput.value = "";
  });
  ["dragover", "dragenter"].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add("dragging"); });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove("dragging"); });
  });
  dropzone.addEventListener("drop", function (e) {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) loadVideo(e.dataTransfer.files[0]);
  });
  $("change-video").addEventListener("click", function () {
    videoPreview.hidden = true;
    dropzone.style.display = "";
    generateBtn.disabled = true;
    resultsSection.hidden = true;
    state.file = null;
  });

  /* ---------- Seeking (iOS-Safari-safe) ---------- */
  function seekTo(t) {
    return new Promise(function (resolve) {
      var done = false;
      var target = Math.max(0, Math.min(t, (videoEl.duration || t) - 0.05));
      function finish(ok) {
        if (done) return;
        done = true;
        videoEl.removeEventListener("seeked", onSeeked);
        clearTimeout(timer);
        resolve(ok);
      }
      function onSeeked() { finish(true); }
      var timer = setTimeout(function () { finish(false); }, 3000);
      videoEl.addEventListener("seeked", onSeeked);
      try { videoEl.currentTime = target; } catch (err) { finish(false); }
    });
  }
  function waitForData() {
    return new Promise(function (resolve) {
      if (videoEl.readyState >= 2) return resolve(true);
      var timer = setTimeout(function () { cleanup(); resolve(false); }, 5000);
      function cleanup() { clearTimeout(timer); videoEl.removeEventListener("loadeddata", onData); }
      function onData() { cleanup(); resolve(true); }
      videoEl.addEventListener("loadeddata", onData);
    });
  }

  /* ---------- Frame analysis ---------- */
  function grayFromImageData(data, w, h) {
    var g = new Float32Array(w * h);
    for (var i = 0; i < w * h; i++) {
      g[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    }
    return g;
  }
  function laplacianStats(gray, w, h) {
    var n = 0, sum = 0, sumSq = 0, sumAbs = 0;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var lap = gray[i - w] + gray[i + w] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
        sum += lap; sumSq += lap * lap; sumAbs += Math.abs(lap); n++;
      }
    }
    var mean = sum / n;
    return { var: Math.max(0, sumSq / n - mean * mean), meanAbs: sumAbs / n };
  }
  function edgeDensityInBox(gray, w, h, x0, y0, x1, y1) {
    var sumAbs = 0, n = 0;
    for (var y = Math.max(1, y0); y < Math.min(h - 1, y1); y++) {
      for (var x = Math.max(1, x0); x < Math.min(w - 1, x1); x++) {
        var i = y * w + x;
        var lap = gray[i - w] + gray[i + w] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
        sumAbs += Math.abs(lap); n++;
      }
    }
    return n ? sumAbs / n : 0;
  }
  function scoreFrame(gray, w, h, prevGray, t) {
    var n = w * h, mean = 0, m2 = 0;
    for (var i = 0; i < n; i++) mean += gray[i];
    mean /= n;
    for (var j = 0; j < n; j++) { var d = gray[j] - mean; m2 += d * d; }
    var std = Math.sqrt(m2 / n);

    var lap = laplacianStats(gray, w, h);
    var sharp = Math.min(1, Math.log1p(lap.var) / Math.log1p(400));
    var bright;
    if (mean >= 70 && mean <= 190) bright = 1;
    else if (mean < 70) bright = Math.max(0, mean / 70);
    else bright = Math.max(0, 1 - (mean - 190) / 65);
    var contrast = Math.min(1, std / 60);

    var centre = edgeDensityInBox(gray, w, h,
      Math.floor(w * 0.25), Math.floor(h * 0.30), Math.ceil(w * 0.75), Math.ceil(h * 0.70));
    var border = lap.meanAbs;
    var subject = Math.max(0, Math.min(1, 0.5 + (centre - border) / 50));

    var sceneChange = false;
    if (prevGray) {
      var diff = 0;
      for (var k = 0; k < n; k++) diff += Math.abs(gray[k] - prevGray[k]);
      sceneChange = (diff / n) > 10;
    }

    var total = (W_SHARP * sharp + W_BRIGHT * bright + W_CONTRAST * contrast + W_SUBJECT * subject) * 100;
    var flags = [];
    if (mean < 12) flags.push("black-frame");
    else if (mean > 245) flags.push("blown-out");
    if (lap.var < 5) flags.push("blurry");
    if (sceneChange) total += SCENE_BONUS;
    if (flags.indexOf("black-frame") !== -1 || flags.indexOf("blown-out") !== -1) total *= 0.1;
    total = Math.max(0, Math.min(100, total));

    return {
      t: Math.round(t * 100) / 100,
      sharpnessVar: Math.round(lap.var * 10) / 10,
      sharpness: Math.round(sharp * 1000) / 1000,
      brightnessMean: Math.round(mean * 10) / 10,
      brightness: Math.round(bright * 1000) / 1000,
      contrastStd: Math.round(std * 10) / 10,
      contrast: Math.round(contrast * 1000) / 1000,
      subject: Math.round(subject * 1000) / 1000,
      nearSceneChange: sceneChange,
      flags: flags,
      total: Math.round(total * 10) / 10
    };
  }
  function pickFinalists(frames, count) {
    var ranked = frames.slice().sort(function (a, b) { return b.total - a.total; });
    var picks = [], used = [];
    var want = count || 3;
    for (var i = 0; i < ranked.length && picks.length < want; i++) {
      var f = ranked[i];
      var ok = true;
      for (var j = 0; j < used.length; j++) {
        if (Math.abs(f.t - used[j]) < MIN_GAP_S) { ok = false; break; }
      }
      if (ok) { picks.push(f); used.push(f.t); }
    }
    return picks;
  }
  function frameParts(f) {
    var parts = [];
    if (f.sharpnessVar >= 150) parts.push("sharp (lap var " + f.sharpnessVar + ")");
    else if (f.sharpnessVar < 20) parts.push("softest of the finalists — won on exposure/subject");
    if (f.brightnessMean >= 70 && f.brightnessMean <= 190) parts.push("well exposed (mean " + f.brightnessMean + ")");
    if (f.contrast >= 0.7) parts.push("strong contrast");
    if (f.subject >= 0.6) parts.push("strong centre subject");
    if (f.nearSceneChange) parts.push("right after a scene change");
    if (f.flags.length) parts.push("flags: " + f.flags.join(", "));
    if (!parts.length) parts.push("best all-round balance of the four scores");
    return parts.join("; ");
  }
  function reasonFor(f, rank, nFrames) {
    return "Rank " + rank + " of " + nFrames + " frames (score " + f.total + "/100). " + frameParts(f) + ".";
  }

  /* ---------- Colour sampling (Matched / Duotone) ---------- */
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, h = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return [h, s, l];
  }
  function relLuminance(r, g, b) {
    function ch(c) { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
  }
  function hexOf(rgb) {
    return "#" + rgb.map(function (c) {
      return ("0" + Math.max(0, Math.min(255, Math.round(c))).toString(16)).slice(-2);
    }).join("").toUpperCase();
  }
  function sampleAccent(smallCanvas) {
    var ctx = smallCanvas.getContext("2d");
    var w = smallCanvas.width, h = smallCanvas.height;
    var data;
    try { data = ctx.getImageData(0, 0, w, h).data; } catch (e) { return null; }
    var buckets = {};
    for (var i = 0; i < data.length; i += 16) {
      var r = data[i], g = data[i + 1], b = data[i + 2];
      var hsl = rgbToHsl(r, g, b);
      if (hsl[1] < 0.25 || hsl[2] < 0.12 || hsl[2] > 0.88) continue;
      var bucket = Math.floor(hsl[0] * 12);
      var bk = buckets[bucket] || (buckets[bucket] = { count: 0, r: 0, g: 0, b: 0, sat: 0 });
      bk.count++; bk.r += r; bk.g += g; bk.b += b; bk.sat += hsl[1];
    }
    var best = null, bestScore = 0;
    Object.keys(buckets).forEach(function (k) {
      var bk = buckets[k];
      var score = bk.count * (bk.sat / bk.count);
      if (score > bestScore) { bestScore = score; best = bk; }
    });
    if (!best || best.count < 6) return null;
    var ar = Math.round(best.r / best.count), ag = Math.round(best.g / best.count), ab = Math.round(best.b / best.count);
    var lum = relLuminance(ar, ag, ab);
    if (lum < 0.12 || lum > 0.88) return null;
    return {
      hex: hexOf([ar, ag, ab]), rgb: [ar, ag, ab],
      luminance: Math.round(lum * 100) / 100,
      sat: Math.round((best.sat / best.count) * 100) / 100
    };
  }
  function duotoneTones(smallCanvas, sampled) {
    var ctx = smallCanvas.getContext("2d");
    var data;
    try { data = ctx.getImageData(0, 0, smallCanvas.width, smallCanvas.height).data; }
    catch (e) { return { dark: [20, 20, 20], light: [246, 241, 235] }; }
    var r = 0, g = 0, b = 0, n = 0;
    for (var i = 0; i < data.length; i += 16) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
    r /= n; g /= n; b /= n;
    var dark = [Math.round(r * 0.28), Math.round(g * 0.28), Math.round(b * 0.28)];
    var light;
    if (sampled) {
      light = sampled.rgb.map(function (c) { return Math.round(c + (255 - c) * 0.45); });
    } else {
      light = [246, 241, 235];
    }
    return { dark: dark, light: light };
  }
  function applyDuotone(ctx, dark, light) {
    var img = ctx.getImageData(0, 0, W, H);
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var l = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      d[i] = dark[0] + (light[0] - dark[0]) * l;
      d[i + 1] = dark[1] + (light[1] - dark[1]) * l;
      d[i + 2] = dark[2] + (light[2] - dark[2]) * l;
    }
    ctx.putImageData(img, 0, 0);
  }

  /* ---------- Text layout helpers ---------- */
  function wrapLines(ctx, fontId, size, text, maxW) {
    ctx.font = fontStr(fontId, size);
    var words = text.split(/\s+/).filter(Boolean), lines = [], cur = "";
    words.forEach(function (word) {
      var trial = cur ? cur + " " + word : word;
      if (ctx.measureText(trial).width <= maxW || !cur) cur = trial;
      else { lines.push(cur); cur = word; }
    });
    if (cur) lines.push(cur);
    return lines;
  }
  function fitHeadline(ctx, fontId, text, maxW, startSize, maxLines, maxH, lineGap) {
    var size = startSize, lines = [];
    while (size > 60) {
      lines = wrapLines(ctx, fontId, size, text, maxW);
      var lineH = Math.round(size * 1.02);
      var totalH = lineH * lines.length + lineGap * (lines.length - 1);
      // A single long word is wider than maxW on its own line — wrapLines
      // can't split it, so the width check must be explicit or the word
      // overflows the panel (caught on Split: "SLEEP." clipped at 150px).
      var widest = 0;
      ctx.font = fontStr(fontId, size);
      lines.forEach(function (ln) {
        widest = Math.max(widest, ctx.measureText(ln).width);
      });
      if (lines.length <= maxLines && totalH <= maxH && widest <= maxW) break;
      size -= 4;
    }
    var lineH2 = Math.round(size * 1.02);
    return { size: size, lines: lines, lineH: lineH2, totalH: lineH2 * lines.length + lineGap * (lines.length - 1) };
  }
  function fitSubFont(ctx, subFontId, text, maxW) {
    var size = 54;
    while (size > 20) {
      ctx.font = fontStr(subFontId, size, true);
      if (ctx.measureText(text).width <= maxW) return size;
      size -= 2;
    }
    return 20;
  }
  function hitSetOf(hitWord) {
    var set = {};
    (hitWord || "").split(/\s+/).forEach(function (w) { if (w) set[w.toUpperCase()] = true; });
    return set;
  }
  function bareWord(w) { return w.replace(/[^A-Za-z0-9’'-]/g, "").toUpperCase(); }

  function drawLines(ctx, lines, x, y, size, fontId, lineH, lineGap, textCol, accent, hitSet, mode) {
    ctx.textBaseline = "top";
    if (mode === "shadow") {
      ctx.shadowColor = "rgba(0,0,0,0.65)";
      ctx.shadowBlur = Math.round(size * 0.12);
      ctx.shadowOffsetY = Math.round(size * 0.02);
    }
    lines.forEach(function (line) {
      ctx.font = fontStr(fontId, size);
      var cx = x;
      line.split(" ").forEach(function (word) {
        var col = hitSet[bareWord(word)] ? accent : textCol;
        if (mode === "outline") {
          ctx.lineJoin = "round";
          ctx.lineWidth = Math.max(6, Math.round(size * 0.075));
          ctx.strokeStyle = "#000000";
          ctx.strokeText(word, cx, y);
        }
        ctx.fillStyle = col;
        ctx.fillText(word, cx, y);
        cx += ctx.measureText(word + " ").width;
      });
      y += lineH + lineGap;
    });
    if (mode === "shadow") { ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; }
    return y;
  }
  function drawScrim(ctx, y0, blockH, scrim, alpha) {
    var top = Math.max(0, y0 - 140), bottom = Math.min(H, y0 + blockH + 140);
    var grad = ctx.createLinearGradient(0, top, 0, bottom);
    var sc = "rgba(" + scrim[0] + "," + scrim[1] + "," + scrim[2] + ",";
    grad.addColorStop(0, sc + "0)");
    grad.addColorStop(0.18, sc + alpha + ")");
    grad.addColorStop(0.82, sc + alpha + ")");
    grad.addColorStop(1, sc + "0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, top, W, bottom - top);
  }
  function layoutY0(layout, blockH) {
    if (layout === "top") return BAND_TOP + 40;
    if (layout === "center") return Math.round((BAND_TOP + BAND_BOTTOM - blockH) / 2);
    return BAND_BOTTOM - blockH - 60;
  }
  function splitNumber(headline) {
    var m = headline.match(/\d[\d,]*(?:\.\d+)?\s?%?\+?/);
    if (m) {
      var num = m[0].trim();
      var rest = headline.replace(m[0], " ").replace(/\s+/g, " ").trim();
      return { num: num, rest: rest };
    }
    var words = headline.split(/\s+/).filter(Boolean);
    return { num: words[0] || "", rest: words.slice(1).join(" ") };
  }

  /* ---------- Cover rendering ---------- */
  function renderCover(t, headline, sub, hitWord, treatment, opts) {
    opts = opts || {};
    var fontId = FONTS[opts.font] ? opts.font : "anton";
    var subFontId = SUB_FONTS[opts.subFont] ? opts.subFont : "fjalla";
    var layout = LAYOUTS.indexOf(opts.layout) !== -1 ? opts.layout : "bottom";
    if (STYLES.indexOf(treatment) === -1) treatment = "classic";

    var canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext("2d");
    var vw = videoEl.videoWidth, vh = videoEl.videoHeight;
    var hitSet = hitSetOf(hitWord);

    // --- Split: frame left, solid type panel right (own geometry) ---
    if (treatment === "split") {
      var PW = 486, FW = W - PW;
      var scale = Math.max(FW / vw, H / vh);
      var dw = vw * scale, dh = vh * scale;
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, FW, H); ctx.clip();
      ctx.drawImage(videoEl, (FW - dw) / 2, (H - dh) / 2, dw, dh);
      ctx.restore();
      ctx.fillStyle = "rgba(0,0,0,0.18)";
      ctx.fillRect(0, 0, FW, H);
      ctx.fillStyle = PANEL;
      ctx.fillRect(FW, 0, PW, H);
      ctx.fillStyle = RED;
      ctx.fillRect(FW - 6, 0, 6, H);
      var px = FW + 40, pw = PW - 80;
      var fit = fitHeadline(ctx, fontId, headline, pw, 150, 6, 1100, 18);
      var subSize = 0, subH = 0;
      if (sub) { subSize = fitSubFont(ctx, subFontId, sub, pw); subH = subSize + 40; }
      var blockH = fit.totalH + subH;
      var y0 = Math.round((H - blockH) / 2);
      drawLines(ctx, fit.lines, px, y0, fit.size, fontId, fit.lineH, 18, WHITE, RED, hitSet, "fill");
      if (sub) {
        ctx.font = fontStr(subFontId, subSize, true);
        ctx.fillStyle = WHITE;
        ctx.fillText(sub, px, y0 + fit.totalH + 40);
      }
      return { canvas: canvas, accent: RED, note: "Frame left, type panel right.", treatment: treatment, font: fontId, layout: "center" };
    }

    // --- Full-frame treatments ---
    var scale2 = Math.max(W / vw, H / vh);
    var dw2 = vw * scale2, dh2 = vh * scale2;
    ctx.drawImage(videoEl, (W - dw2) / 2, (H - dh2) / 2, dw2, dh2);
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.fillRect(0, 0, W, H);

    // Frame stats from the TEXT BAND (bottom 45%) — a bright ceiling
    // shouldn't block the light Desert look on a dark desk/table.
    var small = document.createElement("canvas");
    small.width = 54; small.height = 96;
    var sctx = small.getContext("2d");
    sctx.drawImage(videoEl, 0, 0, 54, 96);
    var sdata = sctx.getImageData(0, 0, 54, 96).data;
    var bandLum = 0, bandN = 0;
    for (var row = 53; row < 96; row++) {
      for (var col = 0; col < 54; col++) {
        var i = (row * 54 + col) * 4;
        bandLum += 0.299 * sdata[i] + 0.587 * sdata[i + 1] + 0.114 * sdata[i + 2];
        bandN++;
      }
    }
    bandLum /= bandN;
    var meanLum = bandLum;

    var accent = RED, textCol = WHITE, scrim = [0, 0, 0], scrimAlpha = 0.65, note = "";
    var mode = "fill", useScrim = true, headlineCap = 200;
    if (treatment === "matched") {
      var sampled = sampleAccent(small);
      if (sampled) {
        accent = sampled.hex;
        note = "Accent " + sampled.hex + " pulled from this frame.";
      } else {
        accent = RED;
        note = "No strong colour in this frame — fell back to red.";
      }
      scrimAlpha = meanLum > 150 ? 0.75 : 0.55;
    } else if (treatment === "desert") {
      if (meanLum < 140) {
        accent = TERRACOTTA; textCol = IVORY; scrim = [90, 62, 54]; scrimAlpha = 0.85;
        note = "Desert palette on a dark frame.";
      } else {
        treatment = "classic";
        note = "Frame too bright for the light Desert look — Classic instead.";
      }
    } else if (treatment === "outline") {
      accent = RED; textCol = WHITE; useScrim = false; mode = "outline";
      note = "White type, hard black outline, no scrim.";
    } else if (treatment === "duotone") {
      var tones = duotoneTones(small, sampleAccent(small));
      applyDuotone(ctx, tones.dark, tones.light);
      accent = RED; textCol = WHITE; scrim = tones.dark; scrimAlpha = 0.45;
      note = "Two-tone grade: " + hexOf(tones.dark) + " → " + hexOf(tones.light) + " from this frame.";
    } else if (treatment === "minimal") {
      accent = RED; textCol = WHITE; useScrim = false; mode = "shadow"; headlineCap = 120;
      note = "Small headline, no scrim.";
    } else if (treatment === "bignumber") {
      accent = RED; textCol = WHITE; scrim = [0, 0, 0]; scrimAlpha = 0.65;
      note = "Stat rendered giant.";
    }
    if (treatment === "classic") {
      accent = RED; textCol = WHITE; scrim = [0, 0, 0]; scrimAlpha = 0.65;
    }

    var subSize2 = 0, subH2 = 0;
    if (sub) { subSize2 = fitSubFont(ctx, subFontId, sub, TEXT_W); subH2 = subSize2 + 46; }

    var y0b, blockHb;
    if (treatment === "bignumber") {
      var parts = splitNumber(headline);
      var numSize = 520;
      while (numSize > 120) {
        ctx.font = fontStr(fontId, numSize);
        if (ctx.measureText(parts.num).width <= TEXT_W) break;
        numSize -= 10;
      }
      var numH = Math.round(numSize * 1.0);
      var restFit = parts.rest
        ? fitHeadline(ctx, fontId, parts.rest, TEXT_W, 150, 3, 500, 24)
        : { size: 150, lines: [], lineH: 153, totalH: 0 };
      blockHb = numH + 24 + restFit.totalH + subH2;
      y0b = layoutY0(layout, blockHb);
      if (useScrim) drawScrim(ctx, y0b, blockHb, scrim, scrimAlpha);
      ctx.font = fontStr(fontId, numSize);
      ctx.textBaseline = "top";
      ctx.fillStyle = hitSet[bareWord(parts.num)] ? accent : textCol;
      ctx.fillText(parts.num, PAD_L, y0b);
      var y = y0b + numH + 24;
      if (parts.rest) {
        y = drawLines(ctx, restFit.lines, PAD_L, y, restFit.size, fontId, restFit.lineH, 24, textCol, accent, hitSet, "fill");
      }
      if (sub) {
        ctx.font = fontStr(subFontId, subSize2, true);
        ctx.fillStyle = textCol;
        ctx.fillText(sub, PAD_L, y + 10);
      }
      return { canvas: canvas, accent: accent, note: note, treatment: treatment, font: fontId, layout: layout };
    }

    var fit2 = fitHeadline(ctx, fontId, headline, TEXT_W, headlineCap, 4, BAND_BOTTOM - BAND_TOP - 200, 36);
    blockHb = fit2.totalH + subH2;
    y0b = layoutY0(layout, blockHb);
    if (useScrim) drawScrim(ctx, y0b, blockHb, scrim, scrimAlpha);
    var yEnd = drawLines(ctx, fit2.lines, PAD_L, y0b, fit2.size, fontId, fit2.lineH, 36, textCol, accent, hitSet, mode);
    if (sub) {
      ctx.font = fontStr(subFontId, subSize2, true);
      ctx.fillStyle = textCol;
      ctx.fillText(sub, PAD_L, yEnd + 10);
    }
    return { canvas: canvas, accent: accent, note: note, treatment: treatment, font: fontId, layout: layout };
  }

  /* ---------- Auto-pick: analyse the frame ---------- */
  // Returns features of the CURRENT video frame (videoEl must be seeked):
  // band/frame luminance, accent + saturation, edge density per band
  // (top/mid/bottom, text zone only), contrast + subject from scoring.
  function analyzeFrame(scored) {
    var small = document.createElement("canvas");
    small.width = 54; small.height = 96;
    var sctx = small.getContext("2d");
    sctx.drawImage(videoEl, 0, 0, 54, 96);
    var data = sctx.getImageData(0, 0, 54, 96).data;
    function lumAt(r, c) {
      var i = (r * 54 + c) * 4;
      return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    // Edge density per band = mean abs horizontal luminance step, text zone only (cols 0-43).
    function bandEdge(r0, r1) {
      var sum = 0, n = 0;
      for (var r = r0; r < r1; r++) {
        for (var c = 0; c < 43; c++) {
          sum += Math.abs(lumAt(r, c + 1) - lumAt(r, c));
          n++;
        }
      }
      return n ? (sum / n) / 255 : 0;
    }
    var frameLum = 0, bandLum = 0, bandN = 0;
    for (var r = 0; r < 96; r++) {
      for (var c = 0; c < 54; c++) frameLum += lumAt(r, c);
      if (r >= 53) { for (var c2 = 0; c2 < 54; c2++) { bandLum += lumAt(r, c2); bandN++; } }
    }
    frameLum /= (96 * 54);
    bandLum /= bandN;
    var accent = sampleAccent(small);
    return {
      bandLum: Math.round(bandLum * 10) / 10,
      frameLum: Math.round(frameLum * 10) / 10,
      accent: accent,
      accentSat: accent ? accent.sat : 0,
      edgeTop: Math.round(bandEdge(0, 29) * 1000) / 1000,
      edgeMid: Math.round(bandEdge(29, 62) * 1000) / 1000,
      edgeBottom: Math.round(bandEdge(62, 96) * 1000) / 1000,
      contrastStd: scored ? scored.contrastStd : 0,
      subject: scored ? scored.subject : 0,
      landscape: state.landscape
    };
  }

  /* ---------- Auto-pick: treatment ---------- */
  // Ranked list of all 8 treatments for this frame + headline, best first.
  // Each entry: {treatment, why}. Rules are priority-ordered; treatments no
  // rule fires for are appended in a fixed fallback order.
  function rankTreatments(feats, headline, hitWord) {
    var hasNumber = /^\s*\d/.test(headline) || /^\d/.test(hitWord || "");
    var ranked = [];
    function add(t, why) {
      if (ranked.every(function (r) { return r.treatment !== t; })) ranked.push({ treatment: t, why: why });
    }
    if (hasNumber && feats.bandLum < 180) {
      add("bignumber", "Your headline leads with a number, so Big Number goes giant.");
    }
    if (feats.landscape) {
      add("split", "Wide clip — Split puts the frame left and the type in its own panel.");
    }
    if (feats.bandLum < 140) {
      add("desert", "Dark frame — the Desert palette reads clean here.");
    }
    if (feats.accent && feats.accentSat >= 0.30) {
      add("matched", "Strong " + feats.accent.hex + " in the frame — Matched pulls it into the hit word.");
    }
    if (feats.bandLum > 175) {
      add("outline", "Bright, busy band behind the type — Outline reads without a heavy box.");
    }
    if (feats.edgeBottom < 0.02 && feats.subject >= 0.5) {
      add("minimal", "Clean frame with clear space at the bottom — Minimal stays out of the way.");
    }
    if (feats.contrastStd >= 45 && !feats.accent) {
      add("duotone", "Flat colour but strong light and shade — Duotone gives it a grade.");
    }
    // Fallbacks, in order, so every treatment stays reachable.
    add("classic", "Balanced frame — Classic, your default system.");
    add("matched", "Matched pulls the frame's own colour into the hit word.");
    add("desert", "Desert palette — your carousel look.");
    add("outline", "Outline reads on any frame, no box needed.");
    add("duotone", "Duotone grades the frame to two tones.");
    add("minimal", "Minimal keeps the type small and clean.");
    add("bignumber", "Big Number puts the stat front and centre.");
    add("split", "Split gives the type its own panel.");
    return ranked;
  }
  function pickTreatment(feats, headline, hitWord, avoid) {
    var ranked = rankTreatments(feats, headline, hitWord);
    avoid = avoid || [];
    for (var i = 0; i < ranked.length; i++) {
      if (avoid.indexOf(ranked[i].treatment) === -1) return ranked[i];
    }
    return ranked[0];
  }

  /* ---------- Auto-pick: font ---------- */
  // Every font is measured against the headline (how big it fits in
  // 3 lines or fewer) plus a small affinity bonus for the treatment and
  // the headline's shape. Biggest honest score wins.
  var FONT_AFFINITY = {
    classic:   { anton: 12 },
    matched:   { oswald: 12 },
    desert:    { fjalla: 12 },
    outline:   { bebas: 14 },
    duotone:   { russo: 14 },
    minimal:   { fjalla: 10, barlow: 8 },
    bignumber: { anton: 16 },
    split:     { staatliches: 14 }
  };
  function pickFont(headline, treatment) {
    var measure = document.createElement("canvas").getContext("2d");
    var words = wordsOf(headline).length;
    var best = null, bestScore = -1, maxSize = 0;
    FONT_IDS.forEach(function (id) {
      var fit = fitHeadline(measure, id, headline, TEXT_W, 200, 3, 2000, 36);
      var bonus = 0;
      var aff = FONT_AFFINITY[treatment] || {};
      if (aff[id]) bonus += aff[id];
      if (id === "anton") bonus += 5;                    // his system, small bias
      if (words <= 2 && id === "teko") bonus += 12;     // short + punchy → tall condensed
      if (words >= 6 && id === "barlow") bonus += 12;   // long headline → narrowest fit
      var score = fit.size + bonus;
      if (fit.size > maxSize) maxSize = fit.size;
      if (score > bestScore) {
        bestScore = score;
        best = { font: id, size: fit.size, bonus: bonus };
      }
    });
    var why;
    if (best.bonus >= 12 && best.size < maxSize) {
      why = FONTS[best.font].label + " suits the " + STYLE_LABELS[treatment] + " treatment.";
    } else {
      why = FONTS[best.font].label + " fits it biggest (" + best.size + "px).";
    }
    return { font: best.font, size: best.size, why: why };
  }

  /* ---------- Auto-pick: layout ---------- */
  // Headline goes in the band with the least edge density (most empty
  // space). Bottom is preferred on near-ties — face stays clear above
  // the type, his established system. Top is penalised slightly: the
  // face usually lives there.
  function pickLayout(feats, treatment) {
    if (treatment === "split") {
      return { layout: "center", why: "Type panel — centred in it." };
    }
    var scored = [
      { layout: "bottom", edge: feats.edgeBottom - 0.012 },
      { layout: "center", edge: feats.edgeMid },
      { layout: "top", edge: feats.edgeTop + 0.008 }
    ];
    scored.sort(function (a, b) { return a.edge - b.edge; });
    var win = scored[0].layout;
    var why = win === "bottom" ? "Headline bottom — the face stays clear above the type."
      : win === "top" ? "Headline top — the bottom of this frame is busy."
      : "Headline centre — top and bottom are both busy here.";
    return { layout: win, why: why };
  }

  function buildReasonLine(c) {
    return "Frame at " + c.t + "s scored " + c.score + "/100 — " + frameParts({ 
      sharpnessVar: c.sharpnessVar, brightnessMean: c.brightnessMean, contrast: c.contrast,
      subject: c.subject, nearSceneChange: c.nearSceneChange, flags: c.flags || []
    }) + ". " + c.treatmentWhy + " " + c.fontWhy + " " + c.layoutWhy;
  }

  /* ---------- Generate ---------- */
  async function loadFonts() {
    var loads = [];
    FONT_IDS.forEach(function (id) {
      loads.push(document.fonts.load(fontStr(id, 100)));
    });
    Object.keys(SUB_FONTS).forEach(function (id) {
      loads.push(document.fonts.load(fontStr(id, 54, true)));
    });
    try { await Promise.all(loads); } catch (e) {}
  }

  async function generate() {
    clearError();
    state.headline = headlineInput.value.trim();
    if (!state.headline) {
      showError("Give it a headline first.");
      return;
    }
    if (!state.file || !state.duration) {
      showError("Import a video first.");
      return;
    }
    generateBtn.disabled = true;
    resultsSection.hidden = true;
    bestCoverEl.innerHTML = "";
    altsEl.innerHTML = "";
    state.covers = [];

    await loadFonts();
    await waitForData();

    // Sample 1 fps, cap 120 frames.
    var fps = 1;
    if (state.duration * fps > MAX_FRAMES) fps = MAX_FRAMES / state.duration;
    var nFrames = Math.max(1, Math.floor(state.duration * fps));
    var small = document.createElement("canvas");
    var sw = SAMPLE_W;
    var sh = Math.max(1, Math.round(SAMPLE_W * (state.vh / state.vw)));
    small.width = sw; small.height = sh;
    var sctx = small.getContext("2d", { willReadFrequently: true });
    var frames = [], prevGray = null, seekedOnce = false;

    for (var i = 0; i < nFrames; i++) {
      var t = Math.min(i / fps + 0.05, state.duration - 0.1);
      var ok = await seekTo(t);
      if (!ok && !seekedOnce) {
        try { await videoEl.play(); videoEl.pause(); } catch (e) {}
        ok = await seekTo(t);
      }
      if (!ok) continue;
      seekedOnce = true;
      sctx.drawImage(videoEl, 0, 0, sw, sh);
      var imgData = sctx.getImageData(0, 0, sw, sh);
      var gray = grayFromImageData(imgData.data, sw, sh);
      frames.push(scoreFrame(gray, sw, sh, prevGray, t));
      prevGray = gray;
      setProgress(10 + Math.round(50 * (i + 1) / nFrames),
        "Scanning your video… frame " + (i + 1) + "/" + nFrames);
      await new Promise(function (r) { setTimeout(r, 0); });
    }
    if (!frames.length) throw new Error("Couldn't read any frames from that video. Try an MP4 or MOV from your camera roll.");
    frames.sort(function (a, b) { return a.t - b.t; });
    state.frames = frames;

    state.finalists = pickFinalists(frames, N_COVERS);
    var hitWord = autoHit(state.headline);
    var usedTreatments = [];

    for (var r = 0; r < state.finalists.length; r++) {
      var f = state.finalists[r];
      setProgress(60 + Math.round(35 * (r + 1) / state.finalists.length),
        "Picking the best look " + (r + 1) + " of " + state.finalists.length + "…");
      await seekTo(f.t);
      var feats = analyzeFrame(f);
      var pick = pickTreatment(feats, state.headline.toUpperCase(), hitWord, usedTreatments);
      usedTreatments.push(pick.treatment);
      var fontPick = pickFont(state.headline.toUpperCase(), pick.treatment);
      var layoutPick = pickLayout(feats, pick.treatment);
      var rendered = renderCover(f.t, state.headline.toUpperCase(), "", hitWord,
        pick.treatment, { font: fontPick.font, subFont: "fjalla", layout: layoutPick.layout });
      var cover = {
        canvas: rendered.canvas, t: f.t, score: f.total,
        sharpnessVar: f.sharpnessVar, brightnessMean: f.brightnessMean,
        contrast: f.contrast, subject: f.subject,
        nearSceneChange: f.nearSceneChange, flags: f.flags,
        reason: reasonFor(f, r + 1, frames.length),
        treatment: rendered.treatment, font: rendered.font, layout: rendered.layout,
        accent: rendered.accent, note: rendered.note,
        treatmentWhy: pick.why, fontWhy: fontPick.why, layoutWhy: layoutPick.why,
        feats: feats
      };
      cover.reasonLine = buildReasonLine(cover);
      state.covers.push(cover);
    }
    hideProgress();
    showResults();
    generateBtn.disabled = false;
  }

  function showResults() {
    var best = state.covers[0];
    resultsNote.textContent = "Scanned " + state.frames.length + " frames from a " +
      fmtDuration(state.duration) + " clip. The app picked the sharpest frame and the " +
      "treatment, font and layout that suit it — two alternates below if you want to swap.";
    bestCoverEl.innerHTML = "";
    var img = document.createElement("img");
    img.alt = "Best cover — " + best.treatment + ", " + best.font + ", " + best.layout + ", score " + best.score;
    img.src = best.canvas.toDataURL("image/png");
    bestCoverEl.appendChild(img);
    reasonLineEl.textContent = best.reasonLine;

    altsEl.innerHTML = "";
    state.covers.slice(1).forEach(function (c, altIdx) {
      var idx = altIdx + 1;
      var card = document.createElement("div");
      card.className = "alt-card";
      var aimg = document.createElement("img");
      aimg.alt = "Alternate " + idx + " — " + c.treatment + ", " + c.font + ", " + c.layout;
      aimg.src = c.canvas.toDataURL("image/png");
      var meta = document.createElement("div");
      meta.className = "alt-meta";
      var styleName = document.createElement("div");
      styleName.className = "alt-style";
      styleName.textContent = "#" + (idx + 1) + " · " + STYLE_LABELS[c.treatment].toUpperCase() +
        " · " + FONTS[c.font].label.toUpperCase() + " · " + c.layout.toUpperCase();
      var swatch = document.createElement("span");
      swatch.className = "swatch";
      swatch.style.background = c.accent;
      styleName.appendChild(swatch);
      var score = document.createElement("p");
      score.className = "alt-score";
      score.textContent = "Score " + c.score + "/100 · frame at " + c.t + "s";
      var use = document.createElement("button");
      use.type = "button";
      use.className = "btn btn-primary";
      use.textContent = "Use this one";
      use.addEventListener("click", function () {
        var moved = state.covers.splice(idx, 1)[0];
        state.covers.unshift(moved);
        showResults();
        resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      var dl = document.createElement("button");
      dl.type = "button";
      dl.className = "btn btn-ghost";
      dl.textContent = "Download";
      dl.addEventListener("click", function () { downloadCover(c, idx); });
      meta.appendChild(styleName);
      meta.appendChild(score);
      card.appendChild(aimg);
      card.appendChild(meta);
      card.appendChild(use);
      card.appendChild(dl);
      altsEl.appendChild(card);
    });
    resultsSection.hidden = false;
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function downloadCover(c, idx) {
    c.canvas.toBlob(function (blob) {
      if (!blob) return;
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "cover-" + (idx + 1) + "-" + c.treatment + "-" + c.font + "-" + c.layout + ".png";
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }, "image/png");
  }
  downloadBestBtn.addEventListener("click", function () {
    if (state.covers[0]) downloadCover(state.covers[0], 0);
  });
  downloadAllBtn.addEventListener("click", function () {
    state.covers.forEach(function (c, idx) {
      setTimeout(function () { downloadCover(c, idx); }, idx * 600);
    });
  });
  startOverBtn.addEventListener("click", function () {
    resultsSection.hidden = true;
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  generateBtn.addEventListener("click", function () {
    generate().catch(function (err) {
      hideProgress();
      generateBtn.disabled = false;
      showError(err && err.message ? err.message : "Something went wrong while making your cover. Try again.");
    });
  });

  /* ---------- Init ---------- */
  state.headline = headlineInput.value.trim();

  // Test hook: core functions exposed for automated verification.
  window.CoverStudio = {
    state: state,
    FONTS: FONTS,
    STYLES: STYLES,
    LAYOUTS: LAYOUTS,
    scoreFrame: scoreFrame,
    pickFinalists: pickFinalists,
    sampleAccent: sampleAccent,
    renderCover: renderCover,
    analyzeFrame: analyzeFrame,
    rankTreatments: rankTreatments,
    pickTreatment: pickTreatment,
    pickFont: pickFont,
    pickLayout: pickLayout,
    loadVideo: loadVideo,
    generate: generate,
    seekTo: seekTo
  };
})();
