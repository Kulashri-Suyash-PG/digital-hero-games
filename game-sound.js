/* =====================================================================
   game-sound.js  -  offline sound for Data Playground
   ---------------------------------------------------------------------
   Every sound and every music loop is SYNTHESISED in the browser with the Web Audio API.
   There are no audio files and nothing is downloaded, so it works with no internet at all.

   GameSound.mount()            adds two small buttons (sound effects / music) in the bottom-left corner
   GameSound.unlock()           call from a tap or key press (browsers keep audio silent until then;
                                this file also unlocks itself on the first tap)
   GameSound.play(name, arg)    one sound effect (names are listed in SFX below)
   GameSound.music(theme)       start a music loop: "forest" | "sherlock" | "indy"   (null = stop)
   GameSound.toggleSfx() / toggleMusic()

   The player's choice (on or off) is remembered on this device.
   ===================================================================== */
(function () {
  "use strict";
  var ctx = null, master = null, sfxG = null, musG = null, noiseBuf = null;
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  var sfxOn = store.get("dp_sfx") !== "0", musOn = store.get("dp_music") !== "0";
  var rnd = Math.random;
  var hz = function (m) { return 440 * Math.pow(2, (m - 69) / 12); };

  function ensure() {
    if (!ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC(); } catch (e) { return null; }
      master = ctx.createGain(); master.gain.value = 0.9; master.connect(ctx.destination);
      sfxG = ctx.createGain(); sfxG.gain.value = sfxOn ? 1 : 0; sfxG.connect(master);
      musG = ctx.createGain(); musG.gain.value = musOn ? 0.55 : 0; musG.connect(master);
      var n = ctx.sampleRate, b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
      for (var i = 0; i < n; i++) d[i] = rnd() * 2 - 1;
      noiseBuf = b;
    }
    if (ctx.state === "suspended") { try { ctx.resume(); } catch (e) {} }
    return ctx;
  }

  /* ---------------------------------------------------------------- building blocks */
  function tone(f, t, d, o) {
    o = o || {};
    var osc = ctx.createOscillator(), g = ctx.createGain(), a = o.a || 0.005, last = osc;
    osc.type = o.type || "sine";
    osc.frequency.setValueAtTime(f, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + d);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.v || 0.2, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    if (o.lp) { var fl = ctx.createBiquadFilter(); fl.type = "lowpass"; fl.frequency.value = o.lp; osc.connect(fl); last = fl; }
    if (o.vib) {                                           /* gentle vibrato (violin-like) */
      var lfo = ctx.createOscillator(), lg = ctx.createGain();
      lfo.frequency.value = 5.2; lg.gain.value = o.vib; lfo.connect(lg); lg.connect(osc.frequency);
      lfo.start(t); lfo.stop(t + a + d + 0.05);
    }
    last.connect(g); g.connect(o.dest || sfxG);
    osc.start(t); osc.stop(t + a + d + 0.05);
  }
  function noise(t, d, o) {
    o = o || {};
    var src = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain(), a = o.a || 0.004;
    src.buffer = noiseBuf; src.loop = true;
    fl.type = o.type || "bandpass"; fl.frequency.setValueAtTime(o.f || 1500, t); fl.Q.value = o.Q || 0.8;
    if (o.f2) fl.frequency.exponentialRampToValueAtTime(o.f2, t + d);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.v || 0.15, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    src.connect(fl); fl.connect(g); g.connect(o.dest || sfxG);
    src.start(t, rnd() * 0.5); src.stop(t + a + d + 0.05);
  }
  function chord(freqs, t, d, o) { freqs.forEach(function (f) { tone(f, t, d, o); }); }

  /* ---------------------------------------------------------------- sound effects */
  var SFX = {
    click:  function (t) { tone(900, t, 0.05, { type: "triangle", v: 0.12 }); },
    tap:    function (t) { tone(520, t, 0.07, { type: "triangle", v: 0.14 }); },
    type:   function (t) { noise(t, 0.03, { type: "highpass", f: 3500, v: 0.12 }); tone(180, t, 0.03, { type: "square", v: 0.04 }); },
    paper:  function (t) { noise(t, 0.2, { f: 1800, f2: 900, Q: 0.6, v: 0.09, a: 0.03 }); },
    correct: function (t) {
      [659.25, 880, 1318.5].forEach(function (f, i) {
        tone(f, t + i * 0.07, 0.28, { type: "triangle", v: 0.17 }); tone(f * 2, t + i * 0.07, 0.2, { v: 0.04 });
      });
    },
    wrong:  function (t) {
      tone(170, t, 0.3, { type: "sawtooth", to: 90, lp: 700, v: 0.2 });
      tone(185, t + 0.01, 0.3, { type: "square", to: 95, lp: 600, v: 0.07 });
    },
    bell:   function (t) {                                   /* detective's desk bell */
      [1318.5, 1760, 2637].forEach(function (f, i) { tone(f, t, 0.9 - i * 0.2, { v: 0.12 / (i + 1) }); });
    },
    found:  function (t) {
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) { tone(f, t + i * 0.06, 0.3, { type: "triangle", v: 0.17 }); });
      tone(2093, t + 0.2, 0.5, { v: 0.05 });
    },
    cell:   function (t, n) { tone(300 + (n || 0) * 45, t, 0.06, { type: "square", lp: 1800, v: 0.045 }); },
    whip:   function (t) {
      noise(t, 0.07, { type: "highpass", f: 2500, v: 0.3 });
      tone(1800, t, 0.12, { type: "sawtooth", to: 200, lp: 3000, v: 0.1 });
    },
    thud:   function (t) { tone(90, t, 0.18, { to: 45, v: 0.3 }); noise(t, 0.08, { type: "lowpass", f: 300, v: 0.2 }); },
    step:   function (t) {
      noise(t, 0.045, { type: "lowpass", f: 500 + rnd() * 300, v: 0.12 });
      tone(140 + rnd() * 30, t, 0.04, { v: 0.05 });
    },
    gate:   function (t) {                                   /* creak, then clunk */
      tone(70, t, 0.5, { type: "sawtooth", to: 120, lp: 500, v: 0.12, vib: 4 });
      tone(95, t + 0.05, 0.4, { type: "sawtooth", to: 60, lp: 420, v: 0.08 });
      SFX.thud(t + 0.45);
    },
    grow:   function (t) {
      tone(55, t, 0.8, { type: "sawtooth", to: 38, lp: 200, v: 0.25 });
      noise(t, 0.7, { type: "lowpass", f: 260, v: 0.18, a: 0.1 });
    },
    chest:  function (t) {
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach(function (f, i) { tone(f, t + i * 0.09, 0.35, { type: "triangle", v: 0.17 }); });
      for (var i = 0; i < 10; i++) tone(2000 + rnd() * 2500, t + 0.3 + i * 0.05, 0.12, { v: 0.04 });
    },
    win:    function (t) {
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) { tone(f, t + i * 0.12, 0.28, { type: "sawtooth", lp: 1700, v: 0.1 }); });
      chord([523.25, 659.25, 783.99, 1046.5], t + 0.55, 1.1, { type: "sawtooth", lp: 1500, v: 0.07, a: 0.03 });
      tone(2093, t + 0.6, 0.8, { v: 0.05 });
    },
    timeup: function (t) {
      [392, 329.63, 261.63].forEach(function (f, i) { tone(f, t + i * 0.2, 0.35, { type: "triangle", v: 0.17 }); });
      tone(130.8, t + 0.6, 0.9, { type: "sawtooth", lp: 500, v: 0.12 });
    },
    tick:   function (t) { tone(1400, t, 0.03, { type: "square", v: 0.045 }); },
    start:  function (t) {
      tone(300, t, 0.25, { type: "triangle", to: 900, v: 0.12 });
      [659.25, 987.77].forEach(function (f, i) { tone(f, t + 0.2 + i * 0.08, 0.35, { type: "triangle", v: 0.13 }); });
    },
    /* ---- dashboard celebration ---- */
    drum:   function (t, n) {                                /* one count of the 3-2-1 */
      var k = n || 1;
      tone(110 + k * 14, t, 0.25, { to: 48, v: 0.38 });
      noise(t, 0.1, { type: "lowpass", f: 380, v: 0.25 });
    },
    roll:   function (t, d) {
      var len = d || 2.2, n = Math.floor(len / 0.04);
      for (var i = 0; i < n; i++) noise(t + i * 0.04, 0.05, { f: 220, Q: 1, v: 0.04 + 0.12 * (i / n) });
    },
    fanfare: function (t) {
      var seq = [[523.25, 0], [523.25, 0.14], [523.25, 0.28], [659.25, 0.42], [783.99, 0.62], [659.25, 0.82], [783.99, 1.0]];
      seq.forEach(function (n) { tone(n[0], t + n[1], 0.22, { type: "sawtooth", lp: 1900, v: 0.1 }); });
      chord([523.25, 659.25, 783.99, 1046.5], t + 1.15, 1.7, { type: "sawtooth", lp: 1600, v: 0.075, a: 0.04 });
      chord([261.63, 329.63], t + 1.15, 1.7, { type: "triangle", v: 0.1 });
      for (var i = 0; i < 14; i++) tone(2200 + rnd() * 2600, t + 1.2 + i * 0.07, 0.15, { v: 0.035 });
    },
    pop:    function (t) {
      noise(t, 0.12, { type: "highpass", f: 1500, v: 0.35 });
      tone(240, t, 0.08, { type: "square", to: 80, v: 0.12 });
      noise(t + 0.05, 0.3, { type: "highpass", f: 6000, v: 0.07 });
    },
    whoosh: function (t) { noise(t, 0.8, { f: 300, f2: 2400, Q: 0.7, v: 0.11, a: 0.25 }); },
    cheer:  function (t) {
      noise(t, 2.4, { f: 1200, Q: 0.3, v: 0.05, a: 0.6 });
      for (var i = 0; i < 70; i++) noise(t + rnd() * 2.4, 0.04, { f: 1800 + rnd() * 2200, Q: 0.7, v: 0.05 + rnd() * 0.06 });
    }
  };

  function play(name, arg) {
    try {
      if (!sfxOn || !SFX[name] || !ensure()) return;
      SFX[name](ctx.currentTime + 0.005, arg);
    } catch (e) {}
  }
  /* play something later (seconds from now) */
  function playIn(sec, name, arg) { setTimeout(function () { play(name, arg); }, Math.max(0, sec * 1000)); }

  /* ---------------------------------------------------------------- music (looping, generated live) */
  function pluck(t, m, d, v, type) { tone(hz(m), t, d, { type: type || "triangle", v: v, dest: musG }); }
  function brass(t, m, d, v) { tone(hz(m), t, d, { type: "sawtooth", lp: 1800, v: v, a: 0.02, dest: musG }); }
  var THEMES = {
    forest: {                                                /* Treasure Hunt: calm woodland */
      spb: 60 / 84 / 2,
      walk: 3,
      step: function (i, t) {
        var sc = [57, 60, 62, 64, 67, 69, 72];
        if (i % 16 === 0) chord([hz(45), hz(52), hz(57)], t, 5.2, { v: 0.05, a: 0.8, dest: musG });
        if (i % 8 === 0) pluck(t, [45, 43, 41, 43][(i / 8) % 4], 1.0, 0.1, "sine");
        if (rnd() < 0.6) { this.walk = Math.max(0, Math.min(6, this.walk + [-2, -1, 0, 1, 2][Math.floor(rnd() * 5)])); pluck(t, sc[this.walk], 0.5, 0.075); }
        if (rnd() < 0.05) {                                  /* a bird */
          var f = 2300 + rnd() * 900; tone(f, t, 0.12, { to: f * 1.35, v: 0.03, dest: musG }); tone(f * 1.2, t + 0.15, 0.1, { to: f * 1.5, v: 0.03, dest: musG });
        }
      }
    },
    sherlock: {                                              /* Emoji Decoder: pizzicato strings, harmonic minor */
      spb: 60 / 100 / 2,
      chords: [[45, 48, 52], [50, 53, 57], [52, 56, 59, 62], [45, 48, 52]],
      lead: [76, 74, 72, 71, 69, 71, 72, 68],
      step: function (i, t) {
        var bar = Math.floor(i / 8) % 4, s = i % 8, c = this.chords[bar];
        var arp = [0, 1, 2, 1, 2, 1, 0, 1][s];
        pluck(t, c[arp % c.length] + 12, 0.3, 0.085);
        if (s === 0 || s === 4) pluck(t, c[0] - 12, 0.5, 0.12, "sine");
        if (i % 32 === 0) {                                  /* a long violin line */
          var m = this.lead[(i / 32) % this.lead.length | 0];
          tone(hz(m), t, 2.4, { type: "sawtooth", lp: 1700, v: 0.045, a: 0.35, vib: 6, dest: musG });
        }
      }
    },
    indy: {                                                  /* Word Hunt: adventure march */
      spb: 60 / 116 / 2,
      motif: { 0: 62, 2: 66, 4: 69, 6: 74, 8: 72, 10: 69, 12: 67, 14: 69 },
      step: function (i, t) {
        var s = i % 16;
        if (s % 8 === 0 || s % 8 === 4) { tone(120, t, 0.22, { to: 45, v: 0.2, dest: musG }); }
        if (s % 8 === 2 || s % 8 === 6) { noise(t, 0.09, { f: 1800, Q: 0.6, v: 0.09, dest: musG }); }
        pluck(t, [38, 38, 45, 38][s % 4], 0.18, 0.12, "sawtooth");
        var m = this.motif[s];
        if (m) brass(t, m, s === 6 || s === 14 ? 0.55 : 0.2, 0.07);
      }
    }
  };
  var M = { name: null, timer: null, next: 0, i: 0 };
  function music(name) {
    if (M.timer) { clearInterval(M.timer); M.timer = null; }
    M.name = name || null;
    if (!name || !THEMES[name]) return;
    if (!ensure()) return;
    M.i = 0; M.next = ctx.currentTime + 0.15;
    M.timer = setInterval(function () {
      try {
        var th = THEMES[M.name];
        while (M.next < ctx.currentTime + 0.5) {
          if (musOn) th.step(M.i, M.next);
          M.next += th.spb; M.i++;
        }
      } catch (e) {}
    }, 120);
  }

  /* ---------------------------------------------------------------- on/off buttons */
  var btns = null;
  function paint() {
    if (!btns) return;
    btns.s.textContent = sfxOn ? "🔊" : "🔇"; btns.s.setAttribute("aria-pressed", sfxOn ? "true" : "false");
    btns.m.textContent = "🎵"; btns.m.style.opacity = musOn ? "1" : ".4"; btns.m.setAttribute("aria-pressed", musOn ? "true" : "false");
    btns.m.style.textDecoration = musOn ? "none" : "line-through";
  }
  function toggleSfx() {
    sfxOn = !sfxOn; store.set("dp_sfx", sfxOn ? "1" : "0"); ensure(); if (sfxG) sfxG.gain.value = sfxOn ? 1 : 0; paint();
    if (sfxOn) play("tap");
  }
  function toggleMusic() {
    musOn = !musOn; store.set("dp_music", musOn ? "1" : "0"); ensure(); if (musG) musG.gain.value = musOn ? 0.55 : 0; paint();
  }
  function mount() {
    if (document.getElementById("gs-btns")) return;
    var st = document.createElement("style");
    st.textContent = "body{padding-bottom:max(62px,calc(env(safe-area-inset-bottom) + 54px))}" +
      "#gs-btns{position:fixed;left:max(10px,env(safe-area-inset-left));bottom:max(10px,env(safe-area-inset-bottom));display:flex;gap:6px;z-index:9000}" +
      "#gs-btns button{width:40px;height:40px;border-radius:50%;border:1px solid rgba(255,255,255,.35);background:rgba(15,15,20,.72);color:#fff;font-size:18px;line-height:1;cursor:pointer;padding:0;box-shadow:0 3px 10px rgba(0,0,0,.4)}" +
      "#gs-btns button:focus-visible{outline:3px solid #6aa8ff;outline-offset:2px}";
    document.head.appendChild(st);
    var box = document.createElement("div"); box.id = "gs-btns";
    var s = document.createElement("button"), m = document.createElement("button");
    s.type = m.type = "button"; s.title = "Sound effects on/off"; m.title = "Music on/off";
    s.setAttribute("aria-label", "Sound effects"); m.setAttribute("aria-label", "Music");
    s.onclick = toggleSfx; m.onclick = toggleMusic;
    box.appendChild(s); box.appendChild(m); document.body.appendChild(box);
    btns = { s: s, m: m }; paint();
  }

  /* browsers keep sound silent until the first tap or key press */
  ["pointerdown", "touchend", "keydown", "click"].forEach(function (ev) {
    window.addEventListener(ev, function () { ensure(); }, { passive: true });
  });

  window.GameSound = {
    unlock: ensure, play: play, playIn: playIn, music: music, mount: mount,
    toggleSfx: toggleSfx, toggleMusic: toggleMusic,
    state: function () { return { sfx: sfxOn, music: musOn }; }
  };
})();
