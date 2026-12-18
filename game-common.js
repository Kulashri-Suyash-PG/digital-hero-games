/* =====================================================================
   game-common.js  -  shared logic for all Data Playground pages
   ---------------------------------------------------------------------
   Every game page loads this file with:  <script src="game-common.js"></script>
   and then only describes itself:

     GameCommon.init({ game, rules, scoreLabel })
     GameCommon.begin(startFn)  -> Player ID popup -> rules popup -> startFn()
     GameCommon.progress(score, tiebreak) -> tell the server the LATEST score (+ optional tie-break, smaller wins)
     GameCommon.end(score, display, tiebreak) -> result popup (score + time played), saves the score
     GameCommon.isActive()      -> true while a player's attempt is running (the landing page asks before closing)
     GameCommon.goHome()        -> back to the landing page

   Landing page only:
     GameCommon.players.generate()   -> register (email + department) and get a Player ID

   Admin tools (downloads, reset, Player ID look-up) live on dashboard.html, not here.

   All data lives in the SQLite file data_playground.db, written by server.py.
   Start the server first:  python server.py   then open http://localhost:8000
   ===================================================================== */
(function () {
  "use strict";

  /* ------------------------------ settings you may change ------------------------------ */
  var HOME_PAGE = "Data_Playground_Landing_Page.html";
  /* -------------------------------------------------------------------------------------- */

  var cfg = { game: "Game", rules: [], scoreLabel: "Score" };
  var session = null, busy = false, beat = null;

  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  var fmtTime = function (s) {
    var m = Math.floor(s / 60), r = s % 60;
    return m + " min " + (r < 10 ? "0" : "") + r + " sec";
  };

  /* ------------------------------------------------------------------ server calls */
  function call(method, path, body) {
    if (location.protocol === "file:")
      return Promise.reject(new Error("This page was opened as a file. Start the server (python server.py) and open http://localhost:8000 instead."));
    var headers = { "Content-Type": "application/json" };
    return fetch(path, { method: method, headers: headers, body: method === "GET" ? undefined : JSON.stringify(body || {}) })
      .catch(function () { throw new Error("Cannot reach the game server. Please check that it is running."); })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) { var e = new Error(d.message || "Something went wrong."); e.code = d.error; e.status = r.status; throw e; }
          return d;
        });
      });
  }

  /* ------------------------------------------------------------------ styles + modal */
  function injectCss() {
    if (document.getElementById("gc-css")) return;
    var s = document.createElement("style");
    s.id = "gc-css";
    s.textContent =
      ".gc-ov{position:fixed;inset:0;z-index:99999;background:rgba(10,12,24,.74);display:flex;align-items:flex-start;justify-content:center;padding:12px;overflow:auto;-webkit-overflow-scrolling:touch;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
      ".gc-card{--b:#fff;--i:#1b1f2a;--m:#667085;--l:#d9dde7;--a:#4f46e5;--w:#fff4d6;--wi:#7a4b00;--wl:#f3c969;background:var(--b);color:var(--i);border:1px solid var(--l);border-radius:18px;padding:22px;width:100%;max-width:520px;margin:auto;box-shadow:0 20px 50px rgba(0,0,0,.4);line-height:1.45;font-size:15px;text-align:left;box-sizing:border-box}" +
      "@media (prefers-color-scheme:dark){.gc-card{--b:#181c30;--i:#eceff8;--m:#9aa3bd;--l:#2c3252;--a:#818cf8;--w:#3b2f10;--wi:#ffe3a1;--wl:#8a6a1f}}" +
      ".gc-card *{box-sizing:border-box}" +
      ".gc-card input.gc-big{font-size:26px;font-weight:800;text-align:center;letter-spacing:.14em;padding:14px 12px}" +
      ".gc-card input.gc-in{font-size:16px}" +
      ".gc-note{margin-top:14px}" +
      ".gc-card h2{margin:0 0 10px;font-size:21px;color:var(--i)}" +
      ".gc-card p{margin:0 0 12px;color:var(--m);font-size:14px}" +
      ".gc-warn{background:var(--w);color:var(--wi);border:1px solid var(--wl);border-radius:12px;padding:12px;margin:0 0 14px;font-size:14px}" +
      ".gc-card input.gc-in{width:100%;padding:12px;border-radius:10px;border:1px solid var(--l);background:transparent;color:var(--i);font:inherit;margin:0}" +
      ".gc-err{min-height:20px;margin:6px 0 4px;color:#ef4444;font-size:13px;font-weight:600}" +
      ".gc-row{display:flex;gap:8px;margin-top:8px}" +
      ".gc-card button.gc-btn{flex:1;font:inherit;font-weight:700;padding:12px 16px;border:0;border-radius:10px;background:var(--a);color:#fff;cursor:pointer;transform:none}" +
      ".gc-card button.gc-btn.alt{background:transparent;color:var(--m);border:1px solid var(--l)}" +
      ".gc-card button.gc-btn.danger{background:#dc2626}" +
      ".gc-card button.gc-btn:disabled{opacity:.5;cursor:not-allowed}" +
      ".gc-card ol{margin:0 0 14px;padding-left:20px;color:var(--i)}.gc-card li{margin:6px 0;font-size:14px}" +
      ".gc-res{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0 12px}" +
      ".gc-res div{border:1px solid var(--l);border-radius:12px;padding:10px 12px;font-size:12px;color:var(--m);text-transform:uppercase;font-weight:600}" +
      ".gc-res b{display:block;margin-top:2px;font-size:20px;color:var(--i);text-transform:none;word-break:break-word}" +
      ".gc-status{font-size:13px;margin:0 0 6px;color:#16a34a;font-weight:600}";
    document.head.appendChild(s);
  }

  function modal(html) {
    injectCss();
    var ov = document.createElement("div");
    ov.className = "gc-ov";
    ov.innerHTML = '<div class="gc-card" role="dialog" aria-modal="true">' + html + "</div>";
    document.body.appendChild(ov);
    fitToViewport(ov);
    return ov;
  }
  /* A phone / tablet keyboard covers the lower part of the screen. Keep the popup inside the part
     that is still visible, and scroll the box being typed in into view, so the typing is never hidden. */
  function fitToViewport(ov) {
    var vv = window.visualViewport;
    function reveal() {
      var f = ov.querySelector("input:focus, textarea:focus");
      if (f && f.scrollIntoView) { try { f.scrollIntoView({ block: "center" }); } catch (e) { f.scrollIntoView(); } }
    }
    ov.addEventListener("focusin", function () { setTimeout(reveal, 120); setTimeout(reveal, 450); });
    if (!vv) return;
    function fit() {
      if (!ov.isConnected) { vv.removeEventListener("resize", fit); vv.removeEventListener("scroll", fit); return; }
      ov.style.inset = "auto";
      ov.style.top = vv.offsetTop + "px"; ov.style.left = vv.offsetLeft + "px";
      ov.style.width = vv.width + "px"; ov.style.height = vv.height + "px";
      reveal();
    }
    vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit); fit();
  }
  function notice(title, text) {
    var ov = modal("<h2>" + esc(title) + "</h2><p>" + text + '</p><div class="gc-row"><button class="gc-btn" id="gc-close">OK</button></div>');
    ov.querySelector("#gc-close").onclick = function () { ov.remove(); };
  }
  /* ------------------------------------------------------------------ dialogs (player) */
  /* Asks for the Player ID only. The server checks that the ID exists and that this
     player has not already played this game. */
  function askId() {
    return new Promise(function (resolve) {
      var ov = modal(
        "<h2>Enter your Player ID</h2>" +
        '<input class="gc-in gc-big" id="gc-id" inputmode="numeric" pattern="[0-9]*" enterkeyhint="go" maxlength="6" autocomplete="off" placeholder="Player ID">' +
        '<div class="gc-err" id="gc-err"></div>' +
        '<div class="gc-row"><button class="gc-btn alt" id="gc-cancel">Cancel</button><button class="gc-btn" id="gc-ok">Continue</button></div>' +
        "<p class=\"gc-note\">A Player ID is required to start <b>" + esc(cfg.game) + "</b>. Each player can play each game only once.</p>" +
        '<div class="gc-warn">⚠️ <b>Enter your correct Player ID.</b> If you enter a wrong ID, your scores will be calculated against the wrong player and may lead to a faulty result.</div>'
      );
      var inp = ov.querySelector("#gc-id"), err = ov.querySelector("#gc-err"), ok = ov.querySelector("#gc-ok");
      setTimeout(function () { inp.focus(); }, 30);
      var submit = function () {
        var v = inp.value.trim();
        if (!v) { err.textContent = "Player ID is required to start the game."; inp.focus(); return; }
        ok.disabled = true; err.textContent = "";
        call("POST", "/api/start", { player_id: v, game: cfg.game, dry_run: true })
          .then(function () { ov.remove(); resolve(v); })
          .catch(function (e) { err.textContent = e.message; ok.disabled = false; inp.select(); });
      };
      ok.onclick = submit;
      inp.addEventListener("keydown", function (e) { if (e.key === "Enter") submit(); e.stopPropagation(); });
      inp.addEventListener("input", function () { err.textContent = ""; });
      ov.querySelector("#gc-cancel").onclick = function () { ov.remove(); resolve(null); };
    });
  }

  function showRules() {
    return new Promise(function (resolve) {
      var rules = (cfg.rules || []).map(function (r) { return "<li>" + r + "</li>"; }).join("");
      var ov = modal(
        "<h2>How to play: " + esc(cfg.game) + "</h2><ol>" + rules + "</ol>" +
        '<div class="gc-err" id="gc-err"></div>' +
        '<div class="gc-row"><button class="gc-btn" id="gc-go">Close &amp; start game ▶</button></div>'
      );
      var go = ov.querySelector("#gc-go"), err = ov.querySelector("#gc-err");
      go.onclick = function () {
        go.disabled = true; err.textContent = "";
        resolve({ ov: ov, err: err, go: go });
      };
    });
  }

  /* ------------------------------------------------------------------ live score saving */
  /* While a game is open the latest score is sent to the server every few seconds, and once more
     (final) when the window is closed, so a player who leaves early still shows their last score. */
  function progressBody(final) {
    var b = { player_id: session.id, game: session.game, time_played_sec: Math.max(0, Math.round((Date.now() - session.at) / 1000)), final: !!final };
    if (session.score != null && isFinite(session.score)) b.score = session.score;
    if (session.tie != null && isFinite(session.tie)) b.tiebreak_ms = Math.round(session.tie);
    return b;
  }
  function sendProgress(final) {
    if (!session || location.protocol === "file:") return;
    var body = JSON.stringify(progressBody(final));
    try {
      if (final && navigator.sendBeacon && navigator.sendBeacon("/api/progress", new Blob([body], { type: "application/json" }))) return;
    } catch (e) {}
    try { fetch("/api/progress", { method: "POST", headers: { "Content-Type": "application/json" }, body: body, keepalive: true }).catch(function () {}); } catch (e) {}
  }
  function stopBeat() { if (beat) { clearInterval(beat); beat = null; } }
  function progress(score, tiebreak) {
    if (!session) return;
    var n = Number(score);
    if (isFinite(n)) session.score = n;
    session.tie = (tiebreak == null || !isFinite(Number(tiebreak))) ? null : Number(tiebreak);
  }
  window.addEventListener("pagehide", function () { if (session) sendProgress(true); });
  /* a refresh / accidental navigation would end the attempt: let the browser ask first */
  window.addEventListener("beforeunload", function (e) {
    if (!session) return;
    e.preventDefault();
    e.returnValue = "";
  });

  /* ------------------------------------------------------------------ public API (games) */
  async function begin(startFn) {
    if (busy) return;
    try { if (window.GameSound) window.GameSound.unlock(); } catch (e) {}
    busy = true;
    try {
      var id = await askId();
      if (!id) return;
      var r = await showRules();
      try {
        /* the player's one attempt is reserved here, the moment the game really starts */
        await call("POST", "/api/start", { player_id: id, game: cfg.game });
      } catch (e) {
        r.ov.remove();
        notice("Cannot start the game", esc(e.message));
        return;
      }
      r.ov.remove();
      api.id = id;
      session = { id: id, game: cfg.game, at: Date.now(), score: null, tie: null };
      stopBeat();
      sendProgress(false);
      beat = setInterval(function () { sendProgress(false); }, 5000);
      startFn();
    } finally {
      busy = false;
    }
  }

  function end(score, display, tiebreak) {
    if (!session) return;
    var s = session;
    session = null;
    stopBeat();
    var secs = Math.max(0, Math.round((Date.now() - s.at) / 1000));
    var ov = modal(
      "<h2>🏁 Game complete</h2>" +
      '<div class="gc-res">' +
      "<div>Player ID<b>" + esc(s.id) + "</b></div>" +
      "<div>" + esc(cfg.scoreLabel) + "<b>" + esc(display != null ? display : score) + "</b></div>" +
      "<div>Time played<b>" + esc(fmtTime(secs)) + "</b></div>" +
      "<div>Game<b>" + esc(s.game) + "</b></div></div>" +
      '<div id="gc-save"><p class="gc-status" style="color:var(--m)">Saving your score…</p></div>' +
      '<div class="gc-row"><button class="gc-btn" id="gc-close">OK</button></div>'
    );
    var btn = ov.querySelector("#gc-close"), timer = null;
    btn.onclick = function () { ov.remove(); if (api.feedbackDue) openFeedback(); };
    var box = ov.querySelector("#gc-save");
    var body = { player_id: s.id, game: s.game, score: Number(score), time_played_sec: secs };
    if (tiebreak != null && isFinite(Number(tiebreak))) body.tiebreak_ms = Math.round(Number(tiebreak));
    call("POST", "/api/finish", body)
      .then(function (d) {
        box.innerHTML = '<p class="gc-status">✅ Your score has been recorded.</p>';
        if (!d.all_done) return;
        /* all games completed: open the feedback page (at once if the popup was already closed) */
        api.feedbackDue = s.id;
        if (!ov.isConnected) { openFeedback(); return; }
        var left = 5, note = document.createElement("p");
        var say = function () { note.textContent = "🎉 You have played all the games! Feedback opens in " + left + " s."; };
        say(); box.appendChild(note);
        btn.textContent = "Give feedback now";
        timer = setInterval(function () {
          if (!ov.isConnected) { clearInterval(timer); return; }
          if (--left > 0) { say(); return; }
          clearInterval(timer); ov.remove(); openFeedback();
        }, 1000);
      })
      .catch(function (e) { box.innerHTML = '<div class="gc-warn">⚠️ Your score could not be saved: ' + esc(e.message) + " Please tell the organiser.</div>"; });
  }

  /* Inside the landing page the feedback form opens over it, so full screen is not lost. */
  function openFeedback() {
    var id = api.feedbackDue;
    if (!id) return;
    api.feedbackDue = "";
    try {
      if (window.parent !== window && window.parent.openFeedback) { window.parent.openFeedback(id); return; }
    } catch (e) {}
    window.location.href = "feedback.html?player_id=" + encodeURIComponent(id);
  }

  function goHome() {
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: "dp-close-game" }, "*"); } catch (e) {}
      return;
    }
    window.location.href = HOME_PAGE;
  }

  function isActive() { return !!session; }

  /* Called by the landing page when the player confirms "leave game": saves the latest score once,
     then forgets the session so closing the frame never raises a "Leave site?" dialog
     (that dialog is what makes the browser drop out of full screen). */
  function release() {
    if (!session) return;
    sendProgress(true);
    session = null;
    stopBeat();
  }

  /* Taps inside the game frame are invisible to the landing page, so tell it about them:
     it uses them to put the browser back into full screen if it was dropped. */
  if (window.parent && window.parent !== window) {
    ["pointerdown", "keydown", "touchend"].forEach(function (t) {
      document.addEventListener(t, function () {
        try { window.parent.postMessage({ type: "dp-gesture" }, "*"); } catch (e) {}
      }, true);
    });
  }

  function init(c) { for (var k in c) cfg[k] = c[k]; }

  /* ------------------------------------------------------------------ player registration (landing page) */
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var BIG = 'style="text-align:center;font-size:56px;font-weight:800;letter-spacing:.08em;color:var(--a);margin:4px 0 12px"';

  function generateId() {
    var ov = modal(
      "<h2>🪪 Generate your Player ID</h2>" +
      "<p>Enter your details once to get your Player ID. You will use it to play every game.</p>" +
      '<input class="gc-in" id="gc-mail" type="email" maxlength="120" autocomplete="off" placeholder="Work email" style="margin-bottom:8px">' +
      '<input class="gc-in" id="gc-dept" maxlength="80" autocomplete="off" placeholder="Department">' +
      '<div class="gc-err" id="gc-err"></div>' +
      '<div class="gc-row"><button class="gc-btn alt" id="gc-cancel">Cancel</button><button class="gc-btn" id="gc-ok">Generate ID</button></div>'
    );
    var ml = ov.querySelector("#gc-mail"), dp = ov.querySelector("#gc-dept"), err = ov.querySelector("#gc-err"), ok = ov.querySelector("#gc-ok");
    setTimeout(function () { ml.focus(); }, 30);
    [ml, dp].forEach(function (el) {
      el.addEventListener("input", function () { err.textContent = ""; });
      el.addEventListener("keydown", function (e) { if (e.key === "Enter") ok.click(); });
    });
    ov.querySelector("#gc-cancel").onclick = function () { ov.remove(); };
    ok.onclick = function () {
      var email = ml.value.trim(), dept = dp.value.trim();
      if (!email || !dept) { err.textContent = "Please fill in your work email and department."; return; }
      if (!EMAIL_RE.test(email)) { err.textContent = "Please enter a valid email address."; ml.focus(); return; }
      ok.disabled = true;
      call("POST", "/api/register", { email: email, department: dept })
        .then(function (d) {
          ov.remove();
          var res = modal(
            "<h2>✅ Player ID generated</h2><p>Your Player ID is:</p><div " + BIG + ">" + esc(d.player_id) + "</div>" +
            '<div class="gc-warn">⚠️ Please remember this ID. You must enter it before every game. If you forget it, ask the organiser: they can look it up.</div>' +
            '<div class="gc-row"><button class="gc-btn" id="gc-close">Got it</button></div>'
          );
          res.querySelector("#gc-close").onclick = function () { res.remove(); };
        })
        .catch(function (e) {
          if (e.code === "exists") {
            ov.remove();
            notice("Player already exists", "A Player ID has already been generated for <b>" + esc(email) + "</b>. If you forgot it, ask the organiser: they can look it up.");
            return;
          }
          err.textContent = e.message; ok.disabled = false;
        });
    };
  }

  var api = {
    init: init, begin: begin, end: end, progress: progress, isActive: isActive, release: release, goHome: goHome, id: "", feedbackDue: "",
    players: { generate: generateId }
  };
  window.GameCommon = api;
})();
