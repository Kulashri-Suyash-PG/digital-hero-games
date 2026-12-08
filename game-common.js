/* =====================================================================
   game-common.js  -  shared logic for all Data Playground pages
   ---------------------------------------------------------------------
   Every game page loads this file with:  <script src="game-common.js"></script>
   and then only describes itself:

     GameCommon.init({ game, rules, video, scoreLabel })
     GameCommon.begin(startFn)  -> Player ID popup -> rules + video popup -> startFn()
     GameCommon.progress(score) -> tell the server the LATEST score (call whenever the score changes)
     GameCommon.end(score)      -> result popup (score + time played), saves the score
     GameCommon.goHome()        -> back to the landing page

   Landing page only:
     GameCommon.players.generate()   -> register (email + department) and get a Player ID
     GameCommon.players.forgot()     -> look up an ID by email
     GameCommon.admin.download() / downloadPlayers() / reset()   (password protected)

   All data lives in the SQLite file data_playground.db, written by server.py.
   Start the server first:  python server.py   then open http://localhost:8000
   ===================================================================== */
(function () {
  "use strict";

  /* ------------------------------ settings you may change ------------------------------ */
  var HOME_PAGE = "Data_Playground_Landing_Page.html";
  var SCORES_FILE = "Data_Playground_Scores.xlsx";
  var PLAYERS_FILE = "Data_Playground_Players.xlsx";
  /* -------------------------------------------------------------------------------------- */

  var XLSX_SRC = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
  var cfg = { game: "Game", rules: [], video: "", scoreLabel: "Score" };
  var session = null, xlsxPromise = null, busy = false, beat = null;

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
  function call(method, path, body, adminPw) {
    if (location.protocol === "file:")
      return Promise.reject(new Error("This page was opened as a file. Start the server (python server.py) and open http://localhost:8000 instead."));
    var headers = { "Content-Type": "application/json" };
    if (adminPw) headers["X-Admin-Password"] = adminPw;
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
      ".gc-ov{position:fixed;inset:0;z-index:99999;background:rgba(10,12,24,.74);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
      ".gc-card{--b:#fff;--i:#1b1f2a;--m:#667085;--l:#d9dde7;--a:#4f46e5;--w:#fff4d6;--wi:#7a4b00;--wl:#f3c969;background:var(--b);color:var(--i);border:1px solid var(--l);border-radius:18px;padding:22px;width:100%;max-width:520px;max-height:calc(100vh - 32px);overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.4);line-height:1.45;font-size:15px;text-align:left;box-sizing:border-box}" +
      "@media (prefers-color-scheme:dark){.gc-card{--b:#181c30;--i:#eceff8;--m:#9aa3bd;--l:#2c3252;--a:#818cf8;--w:#3b2f10;--wi:#ffe3a1;--wl:#8a6a1f}}" +
      ".gc-card *{box-sizing:border-box}" +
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
      ".gc-vid{width:100%;max-height:240px;border-radius:12px;background:#000;display:block;margin:0 0 14px}" +
      ".gc-vidph{border:1px dashed var(--l);border-radius:12px;padding:26px 12px;text-align:center;color:var(--m);font-size:13px;margin:0 0 14px}" +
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
    return ov;
  }
  function notice(title, text) {
    var ov = modal("<h2>" + esc(title) + "</h2><p>" + text + '</p><div class="gc-row"><button class="gc-btn" id="gc-close">OK</button></div>');
    ov.querySelector("#gc-close").onclick = function () { ov.remove(); };
  }
  function loadXLSX() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (!xlsxPromise) {
      xlsxPromise = new Promise(function (res, rej) {
        var s = document.createElement("script");
        s.src = XLSX_SRC;
        s.onload = function () { window.XLSX ? res(window.XLSX) : rej(new Error("Excel library missing")); };
        s.onerror = function () { xlsxPromise = null; rej(new Error("Could not load the Excel library (are you online?)")); };
        document.head.appendChild(s);
      });
    }
    return xlsxPromise;
  }

  /* ------------------------------------------------------------------ dialogs (player) */
  /* Asks for the Player ID only. The server checks that the ID exists and that this
     player has not already played this game. */
  function askId() {
    return new Promise(function (resolve) {
      var ov = modal(
        "<h2>Enter your Player ID</h2>" +
        "<p>A Player ID is required to start <b>" + esc(cfg.game) + "</b>. Each player can play each game only once.</p>" +
        '<div class="gc-warn">⚠️ <b>Enter your correct Player ID.</b> If you enter a wrong ID, your scores will be calculated against the wrong player and may lead to a faulty result.</div>' +
        '<input class="gc-in" id="gc-id" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="Your Player ID">' +
        '<div class="gc-err" id="gc-err"></div>' +
        '<div class="gc-row"><button class="gc-btn alt" id="gc-cancel">Cancel</button><button class="gc-btn" id="gc-ok">Continue</button></div>'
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
      var media = cfg.video
        ? '<video class="gc-vid" id="gc-vid" controls playsinline preload="metadata" src="' + esc(cfg.video) + '"></video>'
        : '<div class="gc-vidph">🎬 Sample video coming soon</div>';
      var ov = modal(
        "<h2>How to play: " + esc(cfg.game) + "</h2><ol>" + rules + "</ol>" + media +
        '<div class="gc-err" id="gc-err"></div>' +
        '<div class="gc-row"><button class="gc-btn" id="gc-go">Close &amp; start game ▶</button></div>'
      );
      var v = ov.querySelector("#gc-vid"), go = ov.querySelector("#gc-go"), err = ov.querySelector("#gc-err");
      if (v) v.addEventListener("error", function () {
        var ph = document.createElement("div");
        ph.className = "gc-vidph";
        ph.innerHTML = "🎬 Sample video coming soon";
        v.replaceWith(ph);
      });
      go.onclick = function () {
        go.disabled = true; err.textContent = "";
        if (v) { try { v.pause(); } catch (e) {} }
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
  function progress(score) {
    if (!session) return;
    var n = Number(score);
    if (isFinite(n)) session.score = n;
  }
  window.addEventListener("pagehide", function () { if (session) sendProgress(true); });

  /* ------------------------------------------------------------------ public API (games) */
  async function begin(startFn) {
    if (busy) return;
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
      session = { id: id, game: cfg.game, at: Date.now(), score: null };
      stopBeat();
      sendProgress(false);
      beat = setInterval(function () { sendProgress(false); }, 5000);
      startFn();
    } finally {
      busy = false;
    }
  }

  function end(score, display) {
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
    ov.querySelector("#gc-close").onclick = function () { ov.remove(); };
    var box = ov.querySelector("#gc-save");
    call("POST", "/api/finish", { player_id: s.id, game: s.game, score: Number(score), time_played_sec: secs })
      .then(function () { box.innerHTML = '<p class="gc-status">✅ Your score has been recorded.</p>'; })
      .catch(function (e) { box.innerHTML = '<div class="gc-warn">⚠️ Your score could not be saved: ' + esc(e.message) + " Please tell the organiser.</div>"; });
  }

  function goHome() {
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: "dp-close-game" }, "*"); } catch (e) {}
      return;
    }
    window.location.href = HOME_PAGE;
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
            '<div class="gc-warn">⚠️ Please remember this ID. You must enter it before every game. If you forget it, use <b>Forgot my ID</b> with your work email.</div>' +
            '<div class="gc-row"><button class="gc-btn" id="gc-close">Got it</button></div>'
          );
          res.querySelector("#gc-close").onclick = function () { res.remove(); };
        })
        .catch(function (e) {
          if (e.code === "exists") {
            ov.remove();
            notice("Player already exists", "A Player ID has already been generated for <b>" + esc(email) + "</b>. If you forgot it, use <b>Forgot my ID</b> on the home page.");
            return;
          }
          err.textContent = e.message; ok.disabled = false;
        });
    };
  }

  function forgotId() {
    var ov = modal(
      "<h2>🔎 Forgot your Player ID?</h2><p>Enter the work email you registered with.</p>" +
      '<input class="gc-in" id="gc-mail" type="email" autocomplete="off" placeholder="Work email">' +
      '<div class="gc-err" id="gc-err"></div>' +
      '<div class="gc-row"><button class="gc-btn alt" id="gc-cancel">Cancel</button><button class="gc-btn" id="gc-ok">Find my ID</button></div>'
    );
    var ml = ov.querySelector("#gc-mail"), err = ov.querySelector("#gc-err"), ok = ov.querySelector("#gc-ok");
    setTimeout(function () { ml.focus(); }, 30);
    ml.addEventListener("input", function () { err.textContent = ""; });
    ml.addEventListener("keydown", function (e) { if (e.key === "Enter") ok.click(); });
    ov.querySelector("#gc-cancel").onclick = function () { ov.remove(); };
    ok.onclick = function () {
      var email = ml.value.trim();
      if (!email) { err.textContent = "Please enter your work email."; return; }
      ok.disabled = true;
      call("POST", "/api/forgot", { email: email })
        .then(function (d) {
          ov.remove();
          var res = modal("<h2>Your Player ID</h2><p>Your Player ID is:</p><div " + BIG + ">" + esc(d.player_id) + '</div><div class="gc-row"><button class="gc-btn" id="gc-close">OK</button></div>');
          res.querySelector("#gc-close").onclick = function () { res.remove(); };
        })
        .catch(function (e) {
          if (e.code === "not_found") {
            ov.remove();
            notice("No player found", "There is no Player ID for <b>" + esc(email) + "</b>. Please use <b>Generate Player ID</b> to register first.");
            return;
          }
          err.textContent = e.message; ok.disabled = false;
        });
    };
  }

  /* ------------------------------------------------------------------ admin (landing page) */
  /* check(password) must return a Promise; it rejects with an Error to show a message in the dialog. */
  function passwordDialog(title, text, okLabel, danger, check) {
    return new Promise(function (resolve) {
      loadXLSX().catch(function () {});
      var ov = modal(
        "<h2>" + esc(title) + "</h2><p>" + text + "</p>" +
        '<input class="gc-in" id="gc-pw" type="password" autocomplete="off" placeholder="Password">' +
        '<div class="gc-err" id="gc-err"></div>' +
        '<div class="gc-row"><button class="gc-btn alt" id="gc-cancel">Cancel</button><button class="gc-btn' + (danger ? " danger" : "") + '" id="gc-ok">' + esc(okLabel) + "</button></div>"
      );
      var inp = ov.querySelector("#gc-pw"), err = ov.querySelector("#gc-err"), ok = ov.querySelector("#gc-ok");
      setTimeout(function () { inp.focus(); }, 30);
      var submit = function () {
        ok.disabled = true;
        check(inp.value).then(function (r) { ov.remove(); resolve(r); })
          .catch(function (e) { err.textContent = e.message; ok.disabled = false; inp.select(); });
      };
      ok.onclick = submit;
      inp.addEventListener("keydown", function (e) { if (e.key === "Enter") submit(); });
      inp.addEventListener("input", function () { err.textContent = ""; });
      ov.querySelector("#gc-cancel").onclick = function () { ov.remove(); resolve(null); };
    });
  }

  function saveXlsx(aoa, widths, sheet, file) {
    return loadXLSX().then(function (X) {
      var ws = X.utils.aoa_to_sheet(aoa);
      ws["!cols"] = widths.map(function (w) { return { wch: w }; });
      var wb = X.utils.book_new();
      X.utils.book_append_sheet(wb, ws, sheet);
      X.writeFile(wb, file);
    });
  }

  async function adminDownload() {
    var data = await passwordDialog("Download scores", "Enter the admin password to download the Excel file.", "Download", false,
      function (pw) { return call("GET", "/api/admin/data", null, pw); });
    if (!data) return;
    try {
      var aoa = [["Player ID"].concat(data.games)];
      data.players.forEach(function (p) {
        var row = [String(p.player_id)];
        data.games.forEach(function (g) {
          var m = data.scores.filter(function (s) { return s.player_id === p.player_id && s.game === g && s.score !== null; })[0];
          row.push(m ? m.score : "");
        });
        aoa.push(row);
      });
      await saveXlsx(aoa, [12].concat(data.games.map(function () { return 18; })), "Scores", SCORES_FILE);
    } catch (e) { notice("Download failed", esc(e.message)); }
  }

  async function adminDownloadPlayers() {
    var data = await passwordDialog("Download player info", "Enter the admin password to download the player list as Excel.", "Download", false,
      function (pw) { return call("GET", "/api/admin/data", null, pw); });
    if (!data) return;
    try {
      var aoa = [["Player ID", "Work Email", "Department", "Registered On"]];
      data.players.forEach(function (p) { aoa.push([String(p.player_id), p.email, p.department, p.registered_at]); });
      await saveXlsx(aoa, [12, 34, 22, 22], "Players", PLAYERS_FILE);
    } catch (e) { notice("Download failed", esc(e.message)); }
  }

  async function adminReset() {
    var res = await passwordDialog("Reset scores",
      "<b>This permanently deletes ALL saved scores</b> (player IDs are kept, and everyone can play every game again). Download the Excel file first if you still need the data.",
      "Delete all scores", true,
      function (pw) { return call("POST", "/api/admin/reset", {}, pw); });
    if (!res) return;
    notice("Scores reset", res.deleted + " score entries have been deleted.");
  }

  var api = {
    init: init, begin: begin, end: end, progress: progress, goHome: goHome, id: "",
    admin: { download: adminDownload, reset: adminReset, downloadPlayers: adminDownloadPlayers },
    players: { generate: generateId, forgot: forgotId }
  };
  window.GameCommon = api;
})();
