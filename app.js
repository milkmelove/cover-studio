/* Cover Studio — @.vicreads
 *
 * Client-side only. The video never leaves the device: frames are sampled
 * from a <video> element, scored on canvas, and covers are rendered on
 * canvas at 1080x1920. No uploads, no server, no cost.
 *
 * Scoring mirrors the CLI cover_generator.py (same weights, same rules):
 *   sharpness  35%  Laplacian variance — blurry frames lose.
 *   brightness 25%  Mean luminance; best 70-190, falls off outside.
 *   contrast   20%  Luminance std-dev — flat frames lose.
 *   subject    20%  Centre-weighted edge density.
 *   Scene-change frames +3. Black / blown-out frames x0.1.
 *   Finalists must be >= 2s apart.
 *
 * Treatments (Auto = one of each):
 *   CLASSIC — white Anton, red #D2202F hit, dark scrim.
 *   MATCHED — accent colour sampled from the frame's own pixels.
 *   DESERT  — carousel palette (Ivory / Terracotta / Desert Mocha).
 *             Only when the frame is dark enough to read; else Classic.
 */

(function () {
  "use strict";

  var W = 1080, H = 1920;
  var WHITE = "#F5F5F5";
  var RED = "#D2202F";
  var IVORY = "#F6F1EB";
  var TERRACOTTA = "#B57F6B";
  var MOCHA = "#5A3E36";
  var PAD_L = 72;
  var TEXT_RIGHT = W - 200;          // 880 — nothing past here (TikTok rail)
  var TEXT_W = TEXT_RIGHT - PAD_L;   // 808
  var BAND_TOP = 300, BAND_BOTTOM = 1620;
  var W_SHARP = 0.35, W_BRIGHT = 0.25, W_CONTRAST = 0.20, W_SUBJECT = 0.20;
  var SCENE_BONUS = 3.0;
  var MIN_GAP_S = 2.0;
  var SAMPLE_W = 320;                // analysis width
  var MAX_FRAMES = 120;

  var state = {
    file: null, videoURL: null, duration: 0, vw: 0, vh: 0, landscape: false,
    headline: "", sub: "", hit: null, hitAuto: true, style: "auto",
    frames: [], finalists: [], covers: []   // covers: {canvas, t, score, reason, treatment, accent, note}
  };

  /* ---------- DOM ---------- */
  function $(id) { return document.getElementById(id); }
  var dropzone = $("dropzone"), fileInput = $("file-input"),
      videoPreview = $("video-preview"), videoEl = $("video-el"),
      videoMeta = $("video-meta"), videoNote = $("video-note"),
      headlineInput = $("headline"), sublineInput = $("subline"),
      hitChips = $("hit-chips"), stylePicker = $("style-picker"),
      generateBtn = $("generate"), progressBox = $("progress"),
      progressFill = $("progress-fill"), progressText = $("progress-text"),
      errorBox = $("error"), resultsSection = $("step-results"),
      resultsNote = $("results-note"), coversEl = $("covers"),
      downloadAllBtn = $("download-all"), startOverBtn = $("start-over");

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

  /* ---------- Headline / hit word ---------- */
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
  function currentHit() {
    if (state.hitAuto) return autoHit(state.headline);
    return state.hit || autoHit(state.headline);
  }
  function renderChips() {
    var ws = wordsOf(state.headline);
    var hit = currentHit();
    hitChips.innerHTML = "";
    ws.forEach(function (w) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "chip" + (cleanWord(w).toUpperCase() === hit.toUpperCase() ? " active" : "");
      b.textContent = w;
      b.addEventListener("click", function () {
        if (state.hitAuto || state.hit !== cleanWord(w)) {
          state.hitAuto = false;
          state.hit = cleanWord(w);
        } else {
          state.hitAuto = true;
          state.hit = null;
        }
        renderChips();
      });
      hitChips.appendChild(b);
    });
  }
  headlineInput.addEventListener("input", function () {
    state.headline = headlineInput.value.trim();
    if (state.hit && wordsOf(state.headline).map(cleanWord).indexOf(state.hit) === -1) {
      state.hitAuto = true; state.hit = null;
    }
    renderChips();
  });
  sublineInput.addEventListener("input", function () { state.sub = sublineInput.value.trim(); });

  /* ---------- Style picker ---------- */
  stylePicker.addEventListener("click", function (e) {
    var btn = e.target.closest(".style-btn");
    if (!btn) return;
    state.style = btn.getAttribute("data-style");
    Array.prototype.forEach.call(stylePicker.querySelectorAll(".style-btn"), function (b) {
      var on = b === btn;
      b.classList.toggle("active", on);
      b.setAttribute("aria-checked", on ? "true" : "false");
    });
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
        videoNote.textContent = "Landscape clip — covers are center-cropped to vertical.";
      } else {
        videoNote.hidden = true;
      }
      generateBtn.disabled = false;
      resultsSection.hidden = true;
      coversEl.innerHTML = "";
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
    // Returns {var, meanAbs} of the 3x3 Laplacian on the interior.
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
  function pickFinalists(frames) {
    var ranked = frames.slice().sort(function (a, b) { return b.total - a.total; });
    var picks = [], used = [];
    for (var i = 0; i < ranked.length && picks.length < 3; i++) {
      var f = ranked[i];
      var ok = true;
      for (var j = 0; j < used.length; j++) {
        if (Math.abs(f.t - used[j]) < MIN_GAP_S) { ok = false; break; }
      }
      if (ok) { picks.push(f); used.push(f.t); }
    }
    return picks;
  }
  function reasonFor(f, rank, nFrames) {
    var parts = [];
    if (f.sharpnessVar >= 150) parts.push("sharp (lap var " + f.sharpnessVar + ")");
    else if (f.sharpnessVar < 20) parts.push("softest of the finalists — won on exposure/subject");
    if (f.brightnessMean >= 70 && f.brightnessMean <= 190) parts.push("well exposed (mean " + f.brightnessMean + ")");
    if (f.contrast >= 0.7) parts.push("strong contrast");
    if (f.subject >= 0.6) parts.push("strong centre subject");
    if (f.nearSceneChange) parts.push("right after a scene change");
    if (f.flags.length) parts.push("flags: " + f.flags.join(", "));
    if (!parts.length) parts.push("best all-round balance of the four scores");
    return "Rank " + rank + " of " + nFrames + " frames (score " + f.total + "/100). " + parts.join("; ") + ".";
  }

  /* ---------- Colour sampling (Matched treatment) ---------- */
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
  function sampleAccent(smallCanvas) {
    var ctx = smallCanvas.getContext("2d");
    var w = smallCanvas.width, h = smallCanvas.height;
    var data;
    try { data = ctx.getImageData(0, 0, w, h).data; } catch (e) { return null; }
    var buckets = {};   // hue bucket -> {count, r, g, b, sat}
    for (var i = 0; i < data.length; i += 16) {   // sample every 4th pixel
      var r = data[i], g = data[i + 1], b = data[i + 2];
      var hsl = rgbToHsl(r, g, b);
      if (hsl[1] < 0.25 || hsl[2] < 0.12 || hsl[2] > 0.88) continue;  // need a real colour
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
    if (lum < 0.12 || lum > 0.88) return null;   // too dark or too pale to read as a hit word
    return { hex: "#" + [ar, ag, ab].map(function (c) {
      return ("0" + c.toString(16)).slice(-2);
    }).join("").toUpperCase(), rgb: [ar, ag, ab], luminance: Math.round(lum * 100) / 100 };
  }

  /* ---------- Cover rendering ---------- */
  function wrapLines(ctx, font, size, text, maxW) {
    ctx.font = size + 'px Anton, "Arial Black", sans-serif';
    var words = text.split(/\s+/).filter(Boolean), lines = [], cur = "";
    words.forEach(function (word) {
      var trial = cur ? cur + " " + word : word;
      if (ctx.measureText(trial).width <= maxW || !cur) cur = trial;
      else { lines.push(cur); cur = word; }
    });
    if (cur) lines.push(cur);
    return lines;
  }
  function fitSubFont(ctx, text, maxW) {
    var size = 54;
    while (size > 20) {
      ctx.font = size + 'px "Fjalla One", "Arial Narrow", sans-serif';
      if (ctx.measureText(text).width <= maxW) return size;
      size -= 2;
    }
    return 20;
  }

  function renderCover(t, headline, sub, hitWord, treatment) {
    var canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext("2d");

    // Frame, cover-cropped to 1080x1920 (landscape gets center-cropped).
    var vw = videoEl.videoWidth, vh = videoEl.videoHeight;
    var scale = Math.max(W / vw, H / vh);
    var dw = vw * scale, dh = vh * scale;
    ctx.drawImage(videoEl, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.fillRect(0, 0, W, H);

    // Frame stats for treatment decisions (downscaled read).
    // What matters is the TEXT BAND — the bottom of the frame, where the
    // headline and scrim sit — not the whole frame (a bright ceiling
    // shouldn't block the light Desert look on a dark desk/table).
    var small = document.createElement("canvas");
    small.width = 54; small.height = 96;
    var sctx = small.getContext("2d");
    sctx.drawImage(videoEl, 0, 0, 54, 96);
    var sdata = sctx.getImageData(0, 0, 54, 96).data;
    var bandLum = 0, bandN = 0;
    for (var row = 53; row < 96; row++) {   // bottom 45% of the frame
      for (var col = 0; col < 54; col++) {
        var i = (row * 54 + col) * 4;
        bandLum += 0.299 * sdata[i] + 0.587 * sdata[i + 1] + 0.114 * sdata[i + 2];
        bandN++;
      }
    }
    bandLum /= bandN;
    var meanLum = bandLum;   // decisions use the band, not the whole frame

    var accent = RED, textCol = WHITE, scrim = [0, 0, 0], scrimAlpha = 0.65, note = "";
    if (treatment === "matched") {
      var sampled = sampleAccent(small);
      if (sampled) {
        accent = sampled.hex;
        note = "Accent " + sampled.hex + " pulled from this frame.";
      } else {
        accent = RED;
        note = "No strong colour in this frame — fell back to red.";
      }
      scrimAlpha = meanLum > 150 ? 0.75 : 0.55;   // brighter frame, heavier scrim
    } else if (treatment === "desert") {
      if (meanLum < 140) {
        accent = TERRACOTTA; textCol = IVORY; scrim = [90, 62, 54]; scrimAlpha = 0.85;
        note = "Desert palette on a dark frame.";
      } else {
        treatment = "classic";
        note = "Frame too bright for the light Desert look — Classic instead.";
      }
    }
    if (treatment === "classic") {
      accent = RED; textCol = WHITE; scrim = [0, 0, 0]; scrimAlpha = 0.65;
    }

    // Lay out the headline first so the scrim band can sit behind it.
    var size = 200, lines = [];
    while (size > 60) {
      lines = wrapLines(ctx, null, size, headline, TEXT_W);
      var lineH = Math.round(size * 1.02);
      var totalH = lineH * lines.length + 36 * (lines.length - 1);
      if (lines.length <= 4 && totalH <= (BAND_BOTTOM - BAND_TOP - 200)) break;
      size -= 4;
    }
    var lineH2 = Math.round(size * 1.02);
    var totalH2 = lineH2 * lines.length + 36 * (lines.length - 1);
    var subSize = 0, subH = 0;
    if (sub) { subSize = fitSubFont(ctx, sub, TEXT_W); subH = subSize + 46; }
    var blockH = totalH2 + subH;
    var y0 = BAND_BOTTOM - blockH - 60;   // text at the bottom of the safe band

    // Scrim band: feathered vertical gradient behind the text block.
    var grad = ctx.createLinearGradient(0, y0 - 140, 0, y0 + blockH + 140);
    var sc = "rgba(" + scrim[0] + "," + scrim[1] + "," + scrim[2] + ",";
    grad.addColorStop(0, sc + "0)");
    grad.addColorStop(0.18, sc + scrimAlpha + ")");
    grad.addColorStop(0.82, sc + scrimAlpha + ")");
    grad.addColorStop(1, sc + "0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, y0 - 140, W, blockH + 280);

    // Headline, word by word; hit word in the accent colour.
    var hitSet = {};
    (hitWord || "").split(/\s+/).forEach(function (w) { if (w) hitSet[w.toUpperCase()] = true; });
    var y = y0;
    lines.forEach(function (line) {
      ctx.font = size + 'px Anton, "Arial Black", sans-serif';
      ctx.textBaseline = "top";
      var x = PAD_L;
      line.split(" ").forEach(function (word) {
        var bare = word.replace(/[^A-Za-z0-9’'-]/g, "").toUpperCase();
        ctx.fillStyle = hitSet[bare] ? accent : textCol;
        ctx.fillText(word, x, y);
        x += ctx.measureText(word + " ").width;
      });
      y += lineH2 + 36;
    });
    if (sub) {
      ctx.font = subSize + 'px "Fjalla One", "Arial Narrow", sans-serif';
      ctx.fillStyle = textCol;
      ctx.fillText(sub, PAD_L, y + 10);
    }
    return { canvas: canvas, accent: accent, note: note, treatment: treatment };
  }

  /* ---------- Generate ---------- */
  async function generate() {
    clearError();
    state.headline = headlineInput.value.trim();
    state.sub = sublineInput.value.trim();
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
    coversEl.innerHTML = "";
    state.covers = [];

    try { await document.fonts.load('200px Anton'); } catch (e) {}
    try { await document.fonts.load('54px "Fjalla One"'); } catch (e) {}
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
        // iOS sometimes needs a play/pause nudge before seeking works.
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
      await new Promise(function (r) { setTimeout(r, 0); });  // let the UI breathe
    }
    if (!frames.length) throw new Error("Couldn't read any frames from that video. Try an MP4 or MOV from your camera roll.");
    frames.sort(function (a, b) { return a.t - b.t; });
    state.frames = frames;

    var finalists = pickFinalists(frames);
    state.finalists = finalists;
    var plan = state.style === "auto"
      ? ["classic", "matched", "desert"]
      : [state.style, state.style, state.style];
    var hitWord = currentHit();

    for (var r = 0; r < finalists.length; r++) {
      var f = finalists[r];
      setProgress(60 + Math.round(35 * (r + 1) / finalists.length),
        "Styling cover " + (r + 1) + " of " + finalists.length + "…");
      await seekTo(f.t);
      var rendered = renderCover(f.t, state.headline.toUpperCase(), state.sub.toUpperCase(), hitWord, plan[r]);
      state.covers.push({
        canvas: rendered.canvas, t: f.t, score: f.total,
        reason: reasonFor(f, r + 1, frames.length),
        treatment: rendered.treatment, accent: rendered.accent, note: rendered.note
      });
    }
    hideProgress();
    showResults();
    generateBtn.disabled = false;
  }

  function showResults() {
    resultsNote.textContent = "Scanned " + state.frames.length + " frames from a " +
      fmtDuration(state.duration) + " clip. Best frame won on sharpness, exposure, contrast and subject.";
    coversEl.innerHTML = "";
    state.covers.forEach(function (c, idx) {
      var card = document.createElement("div");
      card.className = "cover-card";
      var img = document.createElement("img");
      img.alt = "Cover " + (idx + 1) + " — " + c.treatment + " treatment, score " + c.score;
      img.src = c.canvas.toDataURL("image/png");
      var meta = document.createElement("div");
      meta.className = "cover-meta";
      var styleName = document.createElement("div");
      styleName.className = "cover-style";
      styleName.textContent = "#" + (idx + 1) + " · " + c.treatment.toUpperCase();
      var swatch = document.createElement("span");
      swatch.className = "swatch";
      swatch.style.background = c.accent;
      styleName.appendChild(swatch);
      var score = document.createElement("p");
      score.className = "cover-score";
      score.textContent = "Score " + c.score + "/100 · frame at " + c.t + "s";
      var reason = document.createElement("p");
      reason.className = "cover-reason";
      reason.textContent = c.reason + (c.note ? " " + c.note : "");
      var dl = document.createElement("button");
      dl.type = "button";
      dl.className = "btn btn-ghost";
      dl.textContent = "Download this cover";
      dl.addEventListener("click", function () { downloadCover(c, idx); });
      meta.appendChild(styleName);
      meta.appendChild(score);
      meta.appendChild(reason);
      card.appendChild(img);
      card.appendChild(meta);
      card.appendChild(dl);
      coversEl.appendChild(card);
    });
    resultsSection.hidden = false;
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function downloadCover(c, idx) {
    c.canvas.toBlob(function (blob) {
      if (!blob) return;
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "cover-" + (idx + 1) + "-" + c.treatment + ".png";
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }, "image/png");
  }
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
      showError(err && err.message ? err.message : "Something went wrong while making your covers. Try again.");
    });
  });

  /* ---------- Init ---------- */
  state.headline = headlineInput.value.trim();
  state.sub = sublineInput.value.trim();
  renderChips();

  // Test hook: core functions exposed for automated verification.
  window.CoverStudio = {
    state: state,
    scoreFrame: scoreFrame,
    pickFinalists: pickFinalists,
    sampleAccent: sampleAccent,
    renderCover: renderCover,
    loadVideo: loadVideo,
    generate: generate,
    seekTo: seekTo
  };
})();
