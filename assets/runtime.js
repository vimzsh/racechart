/*
 * racechart runtime (neutral renderer) — inlined into generated HTML.
 * Zero imports, deterministic, seekable and clockless: it only draws the
 * frame a seek asks for. Reads window.__RACE__ = RaceData. Draws bar races
 * and two-moment comparison tables from theme tokens only: no images, no
 * character bodies, no per-series marks. Exposes window.__RACE_RENDER__
 * (seek / renderFilm) for the capture loop and the standalone player.
 */
(function () {
  "use strict";
  var data = window.__RACE__;
  if (!data) return;
  var theme = data.theme || {};
  var colors = theme.colors || { bg: "#ffffff", fg: "#111111", muted: "#666666", faint: "#eeeeee", dim: "#444444" };
  var FPS = data.fps || 30;
  var frames = data.frames || [];
  var W = data.width;
  var H = data.height;
  var U = W / 1600;
  var qs = new URLSearchParams(window.location.search);
  var isTable = data.chart === "table";
  var embed = window.__RACE_EMBED__ === true || qs.get("embed") === "1" || navigator.webdriver === true;
  if (embed) window.__RACE_EMBED__ = true;
  var posterScale = Math.max(1, Math.min(4, Number(qs.get("scale") || 1)));
  if (!isFinite(posterScale)) posterScale = 1;

  var canvas = document.getElementById("race-canvas");
  var ctx = canvas.getContext("2d");
  canvas.width = Math.round(W * posterScale);
  canvas.height = Math.round(H * posterScale);
  ctx.scale(posterScale, posterScale);

  var fontSans = theme.fontSans || "sans-serif";
  var fontMono = theme.fontMono || fontSans;
  var fontDisplay = theme.fontDisplay || fontSans;
  var titleWeight = theme.titleWeight || 700;
  var dateWeight = theme.dateWeight || 700;
  var accent = theme.accent || colors.fg;

  function font(size, weight, stack) {
    return String(weight || 400) + " " + size + "px " + stack;
  }
  function trackingPx(size) {
    try { ctx.letterSpacing = ((theme.tracking || 0) * size) + "px"; } catch (e) { /* older canvas */ }
  }
  function noTracking() { try { ctx.letterSpacing = "0px"; } catch (e) { /* older canvas */ } }
  function measure(text, size, weight, stack) {
    ctx.font = font(size, weight, stack);
    return ctx.measureText(String(text)).width;
  }
  function fitSize(text, size, maxW, weight, stack) {
    while (size > 8 && measure(text, size, weight, stack) > maxW) size *= 0.92;
    return size;
  }
  function wrap(text, size, maxW, weight, stack) {
    ctx.font = font(size, weight, stack);
    var words = String(text || "").split(/\s+/).filter(Boolean);
    var lines = [], cur = "";
    for (var i = 0; i < words.length; i++) {
      var next = cur ? cur + " " + words[i] : words[i];
      if (cur && ctx.measureText(next).width > maxW) { lines.push(cur); cur = words[i]; }
      else cur = next;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  }
  function roundRect(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function text(str, x, y, size, weight, stack, color, align) {
    ctx.font = font(size, weight, stack);
    ctx.fillStyle = color;
    ctx.textAlign = align || "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(String(str), x, y);
  }

  // ---------- value formatting ----------
  var fmtMode = (data.valueFormat && data.valueFormat.mode) || "compact";
  var fmtPrefix = (data.valueFormat && data.valueFormat.prefix) || "";
  var fmtSuffix = (data.valueFormat && data.valueFormat.suffix) || "";
  var plainDec = (data.valueFormat && data.valueFormat.decimals) || 0;
  var unitDec = (data.valueFormat && data.valueFormat.unitDecimals) || null;
  var SIGN = fmtMode === "currency" ? "$" : "";
  var UNITS = [[1e12, 1e12, "T"], [1e9, 1e9, "B"], [1e6, 1e6, "M"], [1e4, 1e3, "K"]];
  var unitDecDefault = [2, 2, 2, 1];
  function fixed(v, dec, grouped) {
    var s = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: !!grouped,
    }).format(v);
    return /^-[0.]+$/.test(s) ? s.slice(1) : s;
  }
  function fmt(v) {
    if (v == null || !isFinite(v)) return "n/a";
    var a = Math.abs(v), body;
    if (fmtMode === "compact" || fmtMode === "currency") {
      var ui = -1;
      for (var i = 0; i < UNITS.length; i++) if (a >= UNITS[i][0]) { ui = i; break; }
      if (ui >= 0) {
        var dec = unitDec && unitDec[ui] != null ? unitDec[ui] : unitDecDefault[ui];
        body = fixed(v / UNITS[ui][1], dec, false) + UNITS[ui][2];
        return fmtPrefix + SIGN + body + fmtSuffix;
      }
      body = fixed(v, plainDec, fmtMode === "currency");
      return fmtPrefix + SIGN + body + fmtSuffix;
    }
    if (fmtMode === "percent") return fmtPrefix + fixed(v, plainDec, false) + "%" + fmtSuffix;
    body = fixed(v, plainDec, fmtMode === "number");
    return fmtPrefix + SIGN + body + fmtSuffix;
  }

  // ---------- shared layout ----------
  var margin = Math.max(24, 72 * U);
  var innerW = W - 2 * margin;
  var annoReserve = Math.min(2, (data.annotations || []).length);
  var dateSize0 = 54 * U;
  function headerLayout(frame) {
    var topY = 58 * U;
    var dateText = (frame && frame.dateLabel) || "";
    var dateW = dateText ? measure(dateText, dateSize0, dateWeight, fontDisplay) : 0;
    var titleW = innerW - (dateW ? dateW + 48 * U : 0);
    var titleSize = fitSize(data.title || "", 78 * U, titleW, titleWeight, fontDisplay);
    var lines = wrap(data.title || "", titleSize, titleW, titleWeight, fontDisplay);
    if (lines.length > 2) { titleSize = fitSize(lines.join(" "), titleSize * 0.8, titleW, titleWeight, fontDisplay); lines = wrap(data.title || "", titleSize, titleW, titleWeight, fontDisplay); }
    var titleH = lines.length * titleSize * 1.12;
    var bottom = topY + (data.eyebrow ? 34 * U : 10 * U) + titleH + annoReserve * 32 * U + 30 * U;
    return { topY: topY, dateW: dateW, titleSize: titleSize, lines: lines, bottom: bottom };
  }
  function drawHeader(frame) {
    var hl = headerLayout(frame);
    var y = hl.topY;
    if (data.eyebrow) {
      var es = 25 * U;
      ctx.font = font(es, 500, fontMono);
      ctx.fillStyle = accent;
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      ctx.fillText(String(data.eyebrow).toUpperCase(), margin, y + es);
      y += 34 * U;
    } else y += 10 * U;
    trackingPx(hl.titleSize);
    ctx.font = font(hl.titleSize, titleWeight, fontDisplay);
    ctx.fillStyle = colors.fg;
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    for (var i = 0; i < hl.lines.length; i++) ctx.fillText(hl.lines[i], margin, y + hl.titleSize * 0.85 + i * hl.titleSize * 1.12);
    noTracking();
    // date, top right
    if (frame && frame.dateLabel) {
      trackingPx(dateSize0);
      text(frame.dateLabel, W - margin, y + dateSize0 * 0.85, dateSize0, dateWeight, fontDisplay, theme.dateColor || accent, "right");
      noTracking();
      if (frame.counter) text(frame.counter, W - margin, y + dateSize0 * 0.85 + 34 * U, 24 * U, 500, fontMono, colors.muted, "right");
    }
    // annotations that have appeared (newest last), mono accent lines under the title
    var ay = y + hl.lines.length * hl.titleSize * 1.12 + 30 * U;
    var active = (data.annotations || []).filter(function (a) { return !frame || a.t <= frame.t; }).slice(-annoReserve);
    for (var j = 0; j < active.length; j++) {
      text(active[j].label, margin, ay + 24 * U, 26 * U, 500, fontMono, accent, "left");
      ay += 32 * U;
    }
    return hl.bottom;
  }
  function drawSource() {
    if (data.source) text(data.source, margin, H - 30 * U, 23 * U, 400, fontMono, colors.muted, "left");
  }
  function bg() {
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, W, H);
  }

  // ---------- bar race ----------
  function drawBars(frame) {
    bg();
    var chartTop = drawHeader(frame) + 18 * U;
    var chartBottom = H - 66 * U;
    var topN = Math.max(1, data.topN || 6);
    var rowH = (chartBottom - chartTop) / topN;
    var shown = (data.facts && data.facts.shown) || data.series.map(function (_, k) { return k; });
    var nameSize = 34 * U, valSize = 34 * U;
    var nameW = 0;
    shown.forEach(function (k) { nameW = Math.max(nameW, measure(data.series[k].name, nameSize, 600, fontSans)); });
    var maxNameW = innerW * 0.3;
    if (nameW > maxNameW) { nameSize = fitSize("W", nameSize * (maxNameW / nameW), maxNameW, 600, fontSans); nameW = measure("W".repeat(1), nameSize, 600, fontSans); shown.forEach(function (k) { nameW = Math.max(nameW, measure(data.series[k].name, nameSize, 600, fontSans)); }); }
    var valW = measure(fmt(frame.xmax || 0), valSize, 600, fontSans);
    shown.forEach(function (k) { var v = frame.values[k]; if (v != null) valW = Math.max(valW, measure(fmt(v), valSize, 600, fontSans)); });
    var rankW = theme.showRanks ? 58 * U : 0;
    var gap = 22 * U;
    var nameX = margin + rankW + gap;
    var barX = nameX + nameW + gap;
    var barRight = W - margin - valW - gap;
    var barW = Math.max(10, barRight - barX);
    // gridlines
    if (data.gridlines || theme.showGridlines) {
      ctx.strokeStyle = colors.faint; ctx.lineWidth = Math.max(1, 1.5 * U);
      [0, 0.25, 0.5, 0.75, 1].forEach(function (f) {
        var x = barX + barW * f;
        ctx.beginPath(); ctx.moveTo(x, chartTop); ctx.lineTo(x, chartBottom); ctx.stroke();
        text(fmt((frame.xmax || 0) * f), x, chartTop - 12 * U, 21 * U, 400, fontMono, colors.muted, "center");
      });
    }
    var leader = -1, bestRank = Infinity;
    frame.ranks.forEach(function (r, k) { if (r != null && r < bestRank) { bestRank = r; leader = k; } });
    // every shown series is drawn; `paint` (the series swapping places this
    // frame, falling first) is reordered on top, never drawn alone
    var order = shown.slice().sort(function (a, b) { return (frame.ranks[b] == null ? -1 : frame.ranks[b]) - (frame.ranks[a] == null ? -1 : frame.ranks[a]); });
    if (frame.paint && frame.paint.length) {
      var rest = order.filter(function (k) { return frame.paint.indexOf(k) === -1; });
      order = rest.concat(frame.paint.filter(function (k) { return shown.indexOf(k) !== -1; }));
    }
    var barH = Math.min(rowH * 0.56, 68 * U);
    var radius = (theme.barRadius || 4) * (W / 1000);
    // Lane resolution: eased ranks coincide at a swap midpoint, which would
    // draw two rows on top of each other. Keep a minimum separation between
    // neighbouring lanes (pushing down, then back up from the chart bottom),
    // so a swap reads as two bars passing, never as one garbled row.
    var items = [];
    order.forEach(function (k) {
      var rank = frame.ranks[k], v = frame.values[k];
      if (rank == null || v == null || rank >= topN + 0.5) return;
      items.push({ k: k, rank: rank, v: v, cy: chartTop + rank * rowH + rowH / 2 });
    });
    var byY = items.slice().sort(function (a, b) { return a.cy - b.cy; });
    var minGap = barH * 1.3;
    for (var li = 1; li < byY.length; li++) byY[li].cy = Math.max(byY[li].cy, byY[li - 1].cy + minGap);
    var maxCy = chartBottom - rowH * 0.2;
    if (byY.length && byY[byY.length - 1].cy > maxCy) {
      byY[byY.length - 1].cy = maxCy;
      for (var lj = byY.length - 2; lj >= 0; lj--) byY[lj].cy = Math.min(byY[lj].cy, byY[lj + 1].cy - minGap);
    }
    var cyOf = {};
    // Label resolved lanes, not fractional animation positions during swaps.
    byY.forEach(function (it, i) { cyOf[it.k] = it.cy; it.lane = i + 1; });
    // Clip rows to the chart area: a series leaving the top N fades at the
    // bottom edge instead of sliding over the source line.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, chartTop - 4 * U, W, chartBottom - chartTop + 8 * U);
    ctx.clip();
    items.forEach(function (it) {
      var k = it.k, s = data.series[k], rank = it.rank, v = it.v;
      var cy = cyOf[k];
      var by = cy - barH / 2;
      var alpha = rank > topN - 1 ? Math.max(0, 1 - (rank - (topN - 1))) : 1;
      ctx.save();
      ctx.globalAlpha = alpha;
      if (theme.showRanks) text(String(it.lane), margin, cy + nameSize * 0.35, nameSize, 600, fontSans, colors.muted, "left");
      text(s.name, nameX, cy + nameSize * 0.35, nameSize, 600, fontSans, colors.fg, "left");
      ctx.fillStyle = colors.faint;
      roundRect(barX, by, barW, barH, radius); ctx.fill();
      var frac = frame.xmax > 0 ? Math.max(0, Math.min(1, v / frame.xmax)) : 0;
      if (frac > 0) {
        ctx.fillStyle = theme.leaderAccent && k === leader && theme.accent ? theme.accent : s.color;
        roundRect(barX, by, Math.max(radius * 2, barW * frac), barH, radius); ctx.fill();
      }
      if (theme.meter && barW > 0) {
        // Keep the fill continuous underneath. A thin playhead marks the exact value.
        ctx.fillStyle = colors.bg;
        var step = barW / 48;
        for (var tick = 1; tick < 48; tick++) {
          ctx.fillRect(barX + tick * step - step * 0.08, by, step * 0.16, barH);
        }
        if (frac > 0) {
          ctx.fillStyle = colors.fg;
          ctx.fillRect(barX + barW * frac - 2 * U, by - 4 * U, 4 * U, barH + 8 * U);
        }
      }
      text(fmt(v), W - margin, cy + valSize * 0.35, valSize, 600, fontSans, colors.fg, "right");
      ctx.restore();
    });
    ctx.restore();
    drawSource();
  }

  // ---------- two-moment table ----------
  function drawTable() {
    bg();
    var first = frames[0], last = frames[frames.length - 1];
    var chartTop = drawHeader(last) + 18 * U;
    var chartBottom = H - 66 * U;
    var topN = Math.max(1, data.topN || 6);
    var rows = data.series.map(function (s, k) { return { k: k, name: s.name, color: s.color, a: first ? first.values[k] : null, b: last.values[k] }; })
      .filter(function (r) { return r.b != null; })
      .sort(function (x, y) { return y.b - x.b; })
      .slice(0, topN);
    var rowH = (chartBottom - chartTop) / Math.max(1, rows.length + 1);
    // panel
    ctx.fillStyle = colors.faint;
    roundRect(margin, chartTop, innerW, rowH * (rows.length + 1), 18 * U); ctx.fill();
    var nameSize = 32 * U, valSize = 32 * U;
    var rankW = theme.showRanks ? 58 * U : 0;
    var gap = 22 * U;
    var nameX = margin + rankW + gap + 34 * U;
    var nameW = 0;
    rows.forEach(function (r) { nameW = Math.max(nameW, measure(r.name, nameSize, 600, fontSans)); });
    var colW = (innerW - rankW - nameW - gap * 3 - 50 * U) / 3;
    var cStart = nameX + nameW + gap;
    var e1 = cStart + colW, e2 = e1 + colW, e3 = e2 + colW;
    var hy = chartTop + rowH * 0.62;
    text(first && first.dateLabel ? first.dateLabel : "", e1, hy, 24 * U, 500, fontMono, colors.muted, "right");
    text(last.dateLabel || "", e2, hy, 24 * U, 500, fontMono, colors.muted, "right");
    text("Change", e3, hy, 24 * U, 500, fontMono, colors.muted, "right");
    ctx.strokeStyle = colors.muted; ctx.globalAlpha = 0.35; ctx.lineWidth = Math.max(1, 1.5 * U);
    ctx.beginPath(); ctx.moveTo(margin + 18 * U, chartTop + rowH); ctx.lineTo(W - margin - 18 * U, chartTop + rowH); ctx.stroke();
    ctx.globalAlpha = 1;
    rows.forEach(function (r, i) {
      var cy = chartTop + rowH * (i + 1) + rowH / 2;
      var hero = i === 0;
      if (theme.showRanks) text(String(i + 1), margin + 22 * U, cy + nameSize * 0.35, nameSize, 600, fontSans, colors.muted, "left");
      // series color chip
      ctx.fillStyle = r.color;
      roundRect(nameX - 34 * U, cy - 11 * U, 22 * U, 22 * U, 5 * U); ctx.fill();
      text(r.name, nameX, cy + nameSize * 0.35, nameSize, hero ? 700 : 600, fontSans, hero ? colors.fg : colors.dim, "left");
      text(r.a == null ? "n/a" : fmt(r.a), e1, cy + valSize * 0.35, valSize, 400, fontSans, colors.muted, "right");
      text(fmt(r.b), e2, cy + valSize * 0.35, valSize, hero ? 700 : 600, fontSans, colors.fg, "right");
      var d = r.b != null && r.a != null ? r.b - r.a : null;
      text(d == null ? "n/a" : (d > 0 ? "+" : "") + fmt(d), e3, cy + valSize * 0.35, valSize, 600, fontSans, d != null && d < 0 ? colors.muted : accent, "right");
      if (i < rows.length - 1) {
        ctx.strokeStyle = colors.muted; ctx.globalAlpha = 0.18;
        ctx.beginPath(); ctx.moveTo(margin + 18 * U, chartTop + rowH * (i + 2)); ctx.lineTo(W - margin - 18 * U, chartTop + rowH * (i + 2)); ctx.stroke();
        ctx.globalAlpha = 1;
      }
    });
    drawSource();
  }

  // ---------- film cards ----------
  function easeOut(t) { t = Math.max(0, Math.min(1, t)); return 1 - Math.pow(1 - t, 3); }
  function drawCard(card, t, dur) {
    bg();
    var fadeIn = easeOut(t / 0.4);
    var fadeOut = dur > 0.8 ? easeOut(Math.max(0, (dur - t) / 0.35)) : 1;
    var alpha = Math.min(fadeIn, fadeOut);
    ctx.save();
    ctx.globalAlpha = alpha;
    var cx = W / 2;
    var titleSize = fitSize(card.title || "", 92 * U, W * 0.8, titleWeight, fontDisplay);
    var lines = wrap(card.title || "", titleSize, W * 0.8, titleWeight, fontDisplay);
    var blockH = lines.length * titleSize * 1.15 + (card.subtitle ? 54 * U : 0) + 44 * U;
    var top = (H - blockH) / 2;
    if (card.subtitle) {
      text(card.subtitle, cx, top + 30 * U, 30 * U, 500, fontMono, accent, "center");
      top += 54 * U;
    }
    trackingPx(titleSize);
    ctx.font = font(titleSize, titleWeight, fontDisplay);
    ctx.fillStyle = colors.fg; ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
    for (var i = 0; i < lines.length; i++) ctx.fillText(lines[i], cx, top + titleSize * 0.85 + i * titleSize * 1.15);
    noTracking();
    var rw = 170 * U * easeOut(Math.max(0, (t - 0.2) / 0.5));
    ctx.fillStyle = accent;
    ctx.fillRect(cx - rw / 2, top + lines.length * titleSize * 1.15 + 30 * U, rw, 6 * U);
    ctx.restore();
  }

  // ---------- seek contract ----------
  var currentT = 0;
  var filmT = null;
  function frameAt(t) {
    if (!frames.length) return null;
    if (isTable) return frames[frames.length - 1];
    var idx = Math.max(0, Math.min(frames.length - 1, Math.round(t * FPS)));
    return frames[idx];
  }
  function renderAt(t) {
    currentT = t;
    filmT = null;
    var frame = frameAt(t);
    if (!frame) { bg(); return "empty"; }
    if (isTable) drawTable();
    else drawBars(frame);
    var idx = frames.indexOf(frame);
    return String(idx);
  }
  function renderFilm(t) {
    var film = data.film || null;
    if (!film) return renderAt(t);
    var intro = film.intro, outro = film.outro;
    var start = intro ? intro.duration : 0;
    if (intro && t < start) {
      renderAt(0);
      drawCard(intro, t, intro.duration);
      filmT = t;
      return t < 0.4 ? "intro " + t : "intro";
    }
    var raceT = t - start;
    if (raceT < film.race) { filmT = t; return renderAt(raceT); }
    var over = raceT - film.race;
    renderAt(data.duration);
    filmT = t;
    if (outro && over > 0) {
      drawCard(outro, over, outro.duration);
      return over < 0.4 ? "outro " + over : "outro";
    }
    return String(frames.length - 1);
  }
  function redraw() {
    if (filmT == null) renderAt(currentT);
    else renderFilm(filmT);
  }

  var D = Math.max(data.duration, 0.001);
  window.__RACE_RENDER__ = {
    renderAt: renderAt,
    renderFilm: renderFilm,
    frames: frames.length,
    duration: data.duration,
    seek: function (t) {
      t = Math.max(0, Math.min(D, t));
      if (isNaN(t)) t = 0;
      renderAt(t);
    },
    time: function () { return currentT; },
  };

  if (qs.get("t") != null) {
    var tv = qs.get("t");
    var tVal = tv.indexOf("%") >= 0 ? (parseFloat(tv) / 100) * D : parseFloat(tv);
    if (!isFinite(tVal)) tVal = 0;
    window.__RACE_RENDER__.seek(Math.max(0, Math.min(D, tVal)));
  } else if (qs.get("frame") != null) {
    var fi = Math.max(0, Math.min(frames.length - 1, parseInt(qs.get("frame"), 10) || 0));
    window.__RACE_RENDER__.seek(fi / FPS);
  } else {
    renderAt(0);
  }

  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
    document.fonts.ready.then(function () {
      redraw();
      window.__RACE_READY__ = true;
    });
  } else {
    window.__RACE_READY__ = true;
  }
})();
