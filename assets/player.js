/*
 * racechart player — inlined into the standalone HTML right after the runtime
 * (src/output/html.ts). Zero imports, classic script. It only drives the
 * runtime's seekable timeline: play / scrub / loop / speed. It refuses to
 * start wherever window.__RACE_EMBED__ is set (capture and automation).
 */
(function () {
  "use strict";
  var data = window.__RACE__;
  var render = window.__RACE_RENDER__;
  if (!data || !render) return;
  // ---------- start only as the standalone player ----------
  if (window.__RACE_EMBED__ === true) return; // composition, ?embed=1, automation
  var qs = new URLSearchParams(window.location.search);
  if (qs.get("t") != null || qs.get("frame") != null) return; // frozen seek
  if (navigator.webdriver === true) return;
  if (data.staticMode) return;

  var theme = data.theme;
  var D = Math.max(render.duration, 0.001);
  var playing = false;
  var speed = 1;
  var loop = true;
  var hideTimer = null;

  var ui = document.createElement("div");
  ui.id = "race-ui";
  ui.innerHTML =
    '<button id="race-play" aria-label="play">▶</button>' +
    '<input id="race-scrub" type="range" min="0" max="1000" value="0" step="1" aria-label="timeline"/>' +
    '<span id="race-time">0:00 / 0:00</span>' +
    '<button id="race-loop" aria-label="loop" title="loop">↻</button>' +
    '<button id="race-speed" aria-label="speed" title="speed">1×</button>';
  document.body.appendChild(ui);

  var style = document.createElement("style");
  style.textContent =
    "body{margin:0;background:" + theme.colors.bg + ";display:flex;align-items:center;justify-content:center;height:100vh;overflow:hidden}" +
    "canvas{max-width:100vw;max-height:100vh;width:auto;height:auto}" +
    "#race-ui{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);display:flex;gap:10px;align-items:center;" +
    "background:rgba(0,0,0,.55);backdrop-filter:blur(8px);padding:10px 14px;border-radius:12px;transition:opacity .3s;opacity:0}" +
    "#race-ui.show{opacity:1}" +
    "#race-ui button{background:none;border:none;color:#fff;font-size:15px;cursor:pointer;padding:2px 6px;border-radius:6px}" +
    "#race-ui button:hover{background:rgba(255,255,255,.15)}" +
    "#race-ui button.on{color:#7dd3fc}" +
    "#race-scrub{flex:1;width:280px;accent-color:#fff;cursor:pointer}" +
    "#race-time{color:#ddd;font:12px " + theme.fontMono + ";white-space:nowrap}";
  document.head.appendChild(style);

  var playBtn = document.getElementById("race-play");
  var scrub = document.getElementById("race-scrub");
  var time = document.getElementById("race-time");
  var loopBtn = document.getElementById("race-loop");
  var speedBtn = document.getElementById("race-speed");
  loopBtn.classList.add("on");

  function fmtTime(t) {
    var total = Math.round(t * 10); // tenths of a second
    var tenths = total % 10;
    var whole = Math.floor(total / 10);
    var m = Math.floor(whole / 60);
    var sec = whole % 60;
    return m + ":" + (sec < 10 ? "0" : "") + sec + "." + tenths;
  }
  function updateUI() {
    var t = render.time();
    scrub.value = String(Math.round((t / D) * 1000));
    time.textContent = fmtTime(t) + " / " + fmtTime(D);
    playBtn.textContent = playing ? "❚❚" : "▶";
  }
  function show() {
    ui.classList.add("show");
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () {
      if (!scrub.matches(":hover")) ui.classList.remove("show");
    }, 1800);
  }
  var END_HOLD = 0.6; // seconds the final frame stays on screen before a looping player restarts
  var lastTs = 0;
  var atEnd = false; // the final frame is on screen and the clock for the hold is running
  var endTs = 0;
  function tick(ts) {
    if (!playing) return;
    if (!lastTs) lastTs = ts;
    var dt = Math.min((ts - lastTs) / 1000, 0.25);
    lastTs = ts;
    if (atEnd) {
      // loop: hold the final frame so it can be read, then restart from the top
      if (ts - endTs < END_HOLD * 1000) {
        requestAnimationFrame(tick);
        return;
      }
      atEnd = false;
      render.seek(0);
      updateUI();
      requestAnimationFrame(tick);
      return;
    }
    var nt = render.time() + speed * dt;
    if (nt >= D) {
      // land on the true final frame (t = D, the last baked frame) before
      // looping or stopping, instead of dropping it
      render.seek(D);
      updateUI();
      if (!loop) {
        playing = false;
        updateUI();
        return;
      }
      atEnd = true;
      endTs = ts;
      requestAnimationFrame(tick);
      return;
    }
    render.seek(nt);
    updateUI();
    requestAnimationFrame(tick);
  }
  function play() {
    if (playing) return;
    playing = true;
    lastTs = 0;
    atEnd = false;
    if (render.time() >= D) render.seek(0);
    updateUI();
    requestAnimationFrame(tick);
  }
  function pause() {
    playing = false;
    atEnd = false;
    updateUI();
  }

  playBtn.addEventListener("click", function () {
    playing ? pause() : play();
  });
  scrub.addEventListener("input", function () {
    // read the knob before anything redraws the UI: pause() rewrites it from
    // the time on screen, which used to snap every drag straight back
    var t = (Number(scrub.value) / 1000) * D;
    pause();
    render.seek(t);
    updateUI();
  });
  loopBtn.addEventListener("click", function () {
    loop = !loop;
    loopBtn.classList.toggle("on", loop);
  });
  speedBtn.addEventListener("click", function () {
    speed = speed === 1 ? 2 : speed === 2 ? 0.5 : 1;
    speedBtn.textContent = (speed === 0.5 ? "½" : speed) + "×";
  });
  document.addEventListener("keydown", function (e) {
    if (e.code === "Space") {
      e.preventDefault();
      playing ? pause() : play();
    } else if (e.code === "ArrowRight" || e.code === "ArrowLeft") {
      e.preventDefault(); // a focused scrub knob must not step natively on top of the jump
      pause();
      render.seek(render.time() + (e.code === "ArrowRight" ? 1 : -1));
      updateUI(); // the readout and the knob follow the jump
    }
    show();
  });
  document.addEventListener("mousemove", show);
  render.seek(0);
  playing = true; // before the first updateUI, so the button reads ❚❚ from the start
  updateUI();
  show();
  requestAnimationFrame(tick);
})();
