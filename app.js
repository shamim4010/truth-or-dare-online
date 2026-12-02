// Truth or Dare — Online Multiplayer via Firebase Realtime Database.
// Server-relayed sync: works on any network (no peer-to-peer NAT issues).
// Falls back to local pass-and-play when no Firebase config is present.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const MAX_PLAYERS = 6, WIN_SCORE = 50;
  const bn = (n) => String(n).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);
  const PALETTE = ["#6366f1", "#e8c476", "#2f7fe0", "#e0344c", "#8b5cf6", "#2ea88a"];
  const colorOf = (pid) => { let h = 0; for (const c of String(pid)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };

  // ---------- tiny WebAudio sfx ----------
  let soundOn = localStorage.getItem("tod_sound") !== "0";
  let AC = null;
  function beep(freq, t0, dur, type, vol) {
    if (!soundOn) return;
    try {
      AC = AC || new (window.AudioContext || window.webkitAudioContext)();
      const o = AC.createOscillator(), g = AC.createGain();
      o.type = type || "sine"; o.frequency.value = freq;
      const t = AC.currentTime + t0;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol || 0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(AC.destination);
      o.start(t); o.stop(t + dur + 0.05);
    } catch (e) {}
  }
  const sfx = (kind) => {
    if (kind === "spin") { for (let i = 0; i < 7; i++) beep(300 + i * 90, i * 0.09, 0.08, "triangle", 0.08); }
    if (kind === "card") { beep(520, 0, 0.12, "sine"); beep(780, 0.08, 0.16, "sine"); }
    if (kind === "done") { beep(660, 0, 0.12); beep(880, 0.1, 0.2); }
    if (kind === "skip") { beep(220, 0, 0.2, "sawtooth", 0.06); }
    if (kind === "win") { [523, 659, 784, 1046].forEach((f, i) => beep(f, i * 0.13, 0.25, "triangle", 0.12)); }
    if (kind === "react") { beep(980, 0, 0.08, "sine", 0.06); }
  };
  function boom(big) {
    if (!window.confetti) return;
    try {
      window.confetti({ particleCount: big ? 160 : 45, spread: big ? 100 : 60, origin: { y: 0.7 }, colors: PALETTE });
      if (big) setTimeout(() => window.confetti({ particleCount: 90, spread: 120, origin: { y: 0.4 }, colors: PALETTE }), 350);
    } catch (e) {}
  }
  // local transition trackers
  let lastSpinN = 0, lastCardKey = "", lastReactN = 0, lastStatus = "", spinningUntil = 0, cardStartAt = 0, wheelKey = "";

  // ---------- Firebase init ----------
  let db = null;
  if (window.FIREBASE_CONFIG && window.firebase && window.firebase.database) {
    try {
      firebase.initializeApp(window.FIREBASE_CONFIG);
      db = firebase.database();
    } catch (e) { db = null; }
  }
  let ONLINE = !!db;
  $("bank-info").textContent = `কোনো রেডিমেড লিস্ট নেই: প্রতিটা কার্ড ক্লিকের সময় লাইভ জেনারেট হয় (${bn(window.GEN.counts.truth)}+ Truth আর ${bn(window.GEN.counts.dare)}+ Dare কম্বিনেশন), আর চাইলে Custom লিখে নিজের মতো প্রশ্ন/ডেয়ারও দেওয়া যায়।`;
  function setBadge() {
    $("mode-badge").textContent = ONLINE ? "🌐 অনলাইন মোড (Firebase)" : "📱 লোকাল মোড (একই ফোনে পালা করে খেলো)";
    $("mode-badge").className = "badge " + (ONLINE ? "online" : "local");
  }
  setBadge();

  // ---------- identity ----------
  const me = {
    pid: localStorage.getItem("tod_pid") || (() => { const p = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); localStorage.setItem("tod_pid", p); return p; })(),
    name: localStorage.getItem("tod_name") || "",
  };
  $("inp-name").value = me.name;
  let mood = "adda";
  $("mood-row").addEventListener("click", (e) => {
    const b = e.target.closest("[data-mood]"); if (!b) return;
    mood = b.dataset.mood;
    document.querySelectorAll("#mood-row .mood").forEach((m) => m.classList.toggle("active", m.dataset.mood === mood));
  });
  let roomSize = 6;
  $("size-row").addEventListener("click", (e) => {
    const b = e.target.closest("[data-size]"); if (!b) return;
    roomSize = parseInt(b.dataset.size, 10) || 6;
    document.querySelectorAll("#size-row .mood").forEach((m) => m.classList.toggle("active", m.dataset.size === b.dataset.size));
  });

  // ---------- state ----------
  let code = null;
  let R = null;
  let roomRef = null;
  let subscribed = false;

  function newCode() {
    const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    let s = ""; for (let i = 0; i < 6; i++) s += A[Math.floor(Math.random() * A.length)];
    return s;
  }
  function blankRoom(hostPid, hostName, md, max) {
    return {
      host: hostPid, mood: md, status: "lobby", max: max || MAX_PLAYERS,
      players: { [hostPid]: { name: hostName, score: 0 } },
      turnOrder: [hostPid], turn: 0, round: 1, current: null,
      lastText: "", winner: null, needSpin: true, spin: null, spinCount: 0, feed: [], react: null, pending: null,
    };
  }
  function show(screen) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
    $("screen-" + screen).classList.add("active");
  }
  function myName() {
    const n = $("inp-name").value.trim();
    if (!n) { $("home-error").textContent = "আগে তোমার নাম লেখো!"; return null; }
    me.name = n; localStorage.setItem("tod_name", n);
    return n;
  }
  function playersList() {
    if (!R) return [];
    return (R.turnOrder || []).filter((pid) => R.players && R.players[pid])
      .map((pid) => ({ pid, ...R.players[pid] }));
  }
  function currentPid() { const l = playersList(); return l.length ? l[R.turn % l.length].pid : null; }
  function isMyTurn() { return !ONLINE || currentPid() === me.pid; }

  // ---------- sync ----------
  function persist() { // write local state to Firebase, then render
    render();
    if (ONLINE && roomRef) roomRef.update(R).catch(() => {});
  }
  function subscribe() {
    if (!roomRef || subscribed) return;
    subscribed = true;
    bindChat();
    roomRef.on("value", (snap) => {
      const val = snap.val();
      if (!val) { // room deleted (host left)
        if (R) { alert("হোস্ট রুম ছেড়ে দিয়েছে, খেলা শেষ।"); }
        cleanup(false);
        show("home");
        return;
      }
      delete val.chat;
      R = val;
      render();
      if (R.status === "playing") show("game");
      else if (R.status === "finished") show("winner");
      else show("lobby");
    });
  }
  function act(action) { applyAction(me.pid, action); }

  // ---------- room chat (separate child node, survives state updates) ----------
  let chatRef = null;
  function bindChat() {
    if (!roomRef || chatRef) return;
    chatRef = roomRef.child("chat");
    chatRef.limitToLast(30).on("value", (snap) => renderChat(snap.val()));
  }
  function renderChat(obj) {
    if (!obj) return;
    const msgs = Object.values(obj).sort((a, b) => (a.ts || 0) - (b.ts || 0));
    const html = msgs.map((m) => `<div class="chat-msg"><b style="color:${colorOf(m.pid)}">${escapeHtml(m.name || "?")}</b><span>${escapeHtml(m.text || "")}</span></div>`).join("");
    for (const id of ["chat-list-lobby", "chat-list-game"]) {
      const el = $(id); if (el) { el.innerHTML = html; el.scrollTop = el.scrollHeight; }
    }
  }
  function sendChat(inputId) {
    const inp = $(inputId); if (!inp) return;
    const text = inp.value.trim(); if (!text) return;
    inp.value = "";
    if (ONLINE && chatRef) chatRef.push({ pid: me.pid, name: me.name, text: text.slice(0, 200), ts: Date.now() }).catch(() => {});
  }

  // ---------- game logic ----------
  function drawCard(type) {
    let text = window.GEN[type](R.mood);
    let guard = 0;
    while (text === R.lastText && guard++ < 8) text = window.GEN[type](R.mood);
    return text;
  }
  function pushFeed(text) {
    R.feed = R.feed || [];
    R.feed.unshift(text);
    if (R.feed.length > 6) R.feed.length = 6;
  }
  function applyAction(pid, a) {
    if (!R) return;
    const cur = currentPid();
    switch (a.kind) {
      case "start":
        if (pid === R.host && playersList().length >= 2) { R.status = "playing"; R.needSpin = true; R.spin = null; R.spinCount = 0; R.pending = null; }
        break;
      case "spin": {
        if (R.current || !R.needSpin) return;
        const l = playersList(); if (!l.length) return;
        const idx = Math.floor(Math.random() * l.length);
        const seg = 360 / l.length;
        const desired = idx * seg;
        let deg = (R.spin ? R.spin.deg : 0) + 1800;
        deg += ((desired - (deg % 360)) + 360) % 360;
        R.spin = { target: l[idx].pid, deg, n: (R.spinCount || 0) + 1 };
        R.spinCount = (R.spinCount || 0) + 1;
        if (R.spinCount > 1) R.round = (R.round || 1) + 1;
        R.turn = idx;
        R.needSpin = false;
        pushFeed(`🎡 স্পিনে ${l[idx].name}-এর পালা এলো`);
        break;
      }
      case "choose":
        if (ONLINE && pid !== cur) return;
        if (R.current || R.needSpin || R.pending) return;
        R.pending = { type: a.type, by: cur };
        pushFeed(`${a.type === "truth" ? "💬" : "🔥"} ${R.players[cur].name} ${a.type === "truth" ? "Truth" : "Dare"} বেছেছে, বাকিরা কার্ড ঠিক করছে`);
        break;
      case "deal-random": {
        if (!R.pending || R.current) return;
        if (ONLINE && pid === cur) return;
        const t = R.pending.type;
        R.current = { type: t, text: drawCard(t), by: cur, proof: null, swapped: false, answer: null };
        R.lastText = R.current.text;
        R.pending = null;
        pushFeed(`🎲 Random ${t === "truth" ? "প্রশ্ন" : "টাস্ক"} দেওয়া হলো ${R.players[cur].name}-কে`);
        break;
      }
      case "custom": {
        if (!R.pending || R.current || !a.text) return;
        if (ONLINE && pid === cur) return; // অন্যরা কার্ড দেয়
        const t = R.pending.type;
        R.current = { type: t, text: String(a.text).slice(0, 300), by: cur, proof: null, swapped: true, customBy: pid, answer: null };
        R.lastText = R.current.text;
        R.pending = null;
        pushFeed(`✍️ ${R.players[pid] ? R.players[pid].name : "একজন"} Custom কার্ড দিল ${R.players[cur].name}-কে`);
        break;
      }
      case "swap":
        if (!R.current || R.current.by !== cur) return;
        if (ONLINE && pid !== cur) return;
        if (R.current.swapped || R.current.answer || R.current.proof) return;
        R.current.text = drawCard(R.current.type);
        R.current.swapped = true; R.lastText = R.current.text;
        break;
      case "proof":
        if (!R.current || R.current.by !== cur) return;
        if (ONLINE && pid !== cur) return;
        R.current.proof = a.data;
        pushFeed(`📸 ${R.players[cur].name} Dare-এর প্রমাণ পাঠাল`);
        break;
      case "answer": {
        if (!R.current || R.current.type !== "truth" || R.current.by !== cur) return;
        if (ONLINE && pid !== cur) return;
        if (R.current.answer || !a.text) return;
        R.current.answer = String(a.text).slice(0, 500);
        const ns = Math.max(0, (R.players[cur].score || 0) + 5);
        R.players[cur].score = ns;
        pushFeed(`💬 ${R.players[cur].name} উত্তর জমা দিল (+৫)`);
        if (ns >= WIN_SCORE) { R.status = "finished"; R.winner = cur; R.current = null; }
        break;
      }
      case "done": case "skip": {
        if (!R.current || R.current.by !== cur) return;
        if (ONLINE && pid !== cur) return;
        if (a.kind === "done") {
          if (R.current.type === "truth") {
            if (!R.current.answer) return; // আগে উত্তর Submit করতে হবে
            pushFeed(`➡️ ${R.players[cur].name}-এর কার্ড শেষ, এবার স্পিন`);
          } else {
            if (!R.current.proof) return; // Dare-এ ছবির প্রমাণ বাধ্যতামূলক
            const ns = Math.max(0, (R.players[cur].score || 0) + 5);
            R.players[cur].score = ns;
            pushFeed(`✅ ${R.players[cur].name} Dare শেষ করল (+৫)`);
            R.current = null;
            if (ns >= WIN_SCORE) { R.status = "finished"; R.winner = cur; break; }
            R.needSpin = true;
            break;
          }
        } else {
          const ns = Math.max(0, (R.players[cur].score || 0) - 5);
          R.players[cur].score = ns;
          pushFeed(`⏭️ ${R.players[cur].name} স্কিপ করল (−৫)`);
        }
        R.current = null;
        R.pending = null;
        R.needSpin = true;
        break;
      }
      case "react":
        R.react = { e: String(a.e || "❤️").slice(0, 4), by: pid, n: ((R.react && R.react.n) || 0) + 1 };
        break;
      case "again":
        if (pid !== R.host) return;
        for (const p of playersList()) R.players[p.pid].score = 0;
        R.status = "playing"; R.winner = null; R.turn = 0; R.round = 1; R.current = null; R.needSpin = true; R.spin = null; R.spinCount = 0; R.feed = []; R.react = null; R.pending = null;
        break;
    }
    persist();
  }

  // ---------- create / join ----------
  $("btn-create").addEventListener("click", async () => {
    const name = myName(); if (!name) return;
    $("home-error").textContent = "";
    code = newCode();
    R = blankRoom(me.pid, name, mood, roomSize);
    if (ONLINE) {
      roomRef = db.ref("rooms/" + code);
      try {
        await roomRef.set(R);
        subscribe();
      } catch (e) { $("home-error").textContent = "সার্ভারে রুম খোলা যায়নি, নেট চেক করে আবার চেষ্টা করো।"; return; }
    }
    show("lobby"); render();
  });

  $("btn-join").addEventListener("click", async () => {
    const name = myName(); if (!name) return;
    const c = $("inp-code").value.trim().toUpperCase();
    if (!ONLINE) { $("home-error").textContent = "এখন লোকাল মোড চলছে, অনলাইন রুমে ঢুকতে Firebase config লাগবে।"; return; }
    if (c.length !== 6) { $("home-error").textContent = "৬ অক্ষরের রুম কোড দাও।"; return; }
    $("home-error").textContent = "রুমে ঢোকার চেষ্টা চলছে...";
    code = c;
    roomRef = db.ref("rooms/" + code);
    try {
      const res = await roomRef.transaction((cur) => {
        if (!cur) return cur; // room nai -> abort (undefined return would delete; null check below)
        if (cur.players && cur.players[me.pid]) return cur; // rejoin
        const count = cur.turnOrder ? cur.turnOrder.length : 0;
        if (count >= (cur.max || MAX_PLAYERS)) return; // abort: full
        cur.players = cur.players || {};
        cur.players[me.pid] = { name: name.slice(0, 20), score: 0 };
        cur.turnOrder = cur.turnOrder || [];
        cur.turnOrder.push(me.pid);
        return cur;
      });
      if (!res.committed || !res.snapshot.val()) { $("home-error").textContent = "এই কোডে কোনো রুম পাওয়া যায়নি।"; roomRef = null; return; }
      const val = res.snapshot.val();
      if (!(val.players && val.players[me.pid])) { $("home-error").textContent = "রুম ভর্তি হয়ে গেছে (হোস্ট যতজন সিলেক্ট করেছে ততজনই হয়ে গেছে)।"; roomRef = null; return; }
      R = val;
      subscribe();
      show("lobby"); render();
    } catch (e) { $("home-error").textContent = "কানেকশনে সমস্যা, আবার চেষ্টা করো।"; }
  });

  // ---------- UI events ----------
  $("btn-truth").addEventListener("click", () => act({ kind: "choose", type: "truth" }));
  $("btn-dare").addEventListener("click", () => act({ kind: "choose", type: "dare" }));
  $("btn-swap").addEventListener("click", () => act({ kind: "swap" }));
  $("btn-done").addEventListener("click", () => act({ kind: "done" }));
  $("btn-skip").addEventListener("click", () => act({ kind: "skip" }));
  $("btn-start").addEventListener("click", () => {
    if (playersList().length < 2) { $("lobby-error").textContent = "খেলা শুরুর জন্য অন্তত ২ জন লাগবে।"; return; }
    act({ kind: "start" }); show("game");
  });
  $("btn-again").addEventListener("click", () => { act({ kind: "again" }); show("game"); });
  $("btn-spin").addEventListener("click", () => act({ kind: "spin" }));
  function paintSoundBtn() { $("btn-sound").textContent = soundOn ? "🔊" : "🔇"; }
  paintSoundBtn();
  $("btn-sound").addEventListener("click", () => { soundOn = !soundOn; localStorage.setItem("tod_sound", soundOn ? "1" : "0"); paintSoundBtn(); if (soundOn) sfx("card"); });
  $("react-bar").addEventListener("click", (e) => {
    const b = e.target.closest("[data-react]"); if (!b || !R || R.status !== "playing") return;
    act({ kind: "react", e: b.dataset.react });
  });
  function floatEmoji(e) {
    const layer = $("float-layer"); if (!layer) return;
    const el = document.createElement("div");
    el.className = "float-emoji"; el.textContent = e;
    el.style.left = (12 + Math.random() * 72) + "%";
    layer.appendChild(el);
    setTimeout(() => el.remove(), 2300);
  }

  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const max = 800, scale = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        resolve(cv.toDataURL("image/jpeg", 0.68));
      };
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }
  $("btn-proof").addEventListener("click", async () => {
    const f = $("inp-proof").files[0];
    if (!f) { $("proof-status").textContent = "আগে ছবি বেছে নাও।"; return; }
    $("proof-status").textContent = "পাঠানো হচ্ছে...";
    try { act({ kind: "proof", data: await compressImage(f) }); $("proof-status").textContent = "প্রমাণ পাঠানো হয়েছে ✅"; }
    catch (e) { $("proof-status").textContent = "পাঠানো যায়নি, আবার চেষ্টা করো।"; }
  });

  $("btn-custom-send").addEventListener("click", () => {
    const text = $("custom-text").value.trim();
    if (!text) { $("custom-status").textContent = "আগে প্রশ্ন/টাস্কটা লেখো।"; return; }
    act({ kind: "custom", text });
    $("custom-text").value = "";
    $("custom-status").textContent = "পাঠানো হয়েছে ✅";
  });
  $("btn-random").addEventListener("click", () => act({ kind: "deal-random" }));
  $("btn-answer").addEventListener("click", () => {
    const text = $("answer-text").value.trim();
    if (!text) return;
    act({ kind: "answer", text });
    $("answer-text").value = "";
  });
  $("btn-chat-lobby").addEventListener("click", () => sendChat("chat-input-lobby"));
  $("btn-chat-game").addEventListener("click", () => sendChat("chat-input-game"));
  for (const id of ["chat-input-lobby", "chat-input-game"]) {
    $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") sendChat(id); });
  }

  $("btn-copy").addEventListener("click", () => { if (navigator.clipboard) navigator.clipboard.writeText(code); $("btn-copy").textContent = "✅ কপি হয়েছে"; setTimeout(() => $("btn-copy").textContent = "📋 কোড কপি করো", 1500); });

  $("btn-local-add").addEventListener("click", () => {
    if (ONLINE || !R) return;
    const n = $("local-name").value.trim(); if (!n) return;
    if (playersList().length >= (R.max || MAX_PLAYERS)) { $("lobby-error").textContent = `রুমের ধারণক্ষমতা (${bn(R.max || MAX_PLAYERS)} জন) পূর্ণ হয়ে গেছে।`; return; }
    const pid = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    R.players[pid] = { name: n, score: 0 }; R.turnOrder.push(pid);
    $("local-name").value = ""; render();
  });

  function cleanup(deleteRoom) {
    if (chatRef) { try { chatRef.off(); } catch (e) {} chatRef = null; }
    if (roomRef) {
      try { roomRef.off(); } catch (e) {}
      if (ONLINE && deleteRoom) {
        if (R && R.host === me.pid) roomRef.remove().catch(() => {});
        else roomRef.child("players/" + me.pid).remove().catch(() => {});
      }
    }
    roomRef = null; subscribed = false; R = null; code = null;
  }
  function leave() { cleanup(true); show("home"); }
  $("btn-leave-lobby").addEventListener("click", leave);
  $("btn-leave-game").addEventListener("click", leave);
  $("btn-home").addEventListener("click", leave);

  // ---------- render ----------
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function playerLi(p, leaderPid) {
    const tags = [];
    if (R.host === p.pid) tags.push('<span class="tag host">হোস্ট</span>');
    if (leaderPid === p.pid) tags.push('<span class="tag leader">এগিয়ে আছে</span>');
    const pct = Math.min(100, Math.round(((p.score || 0) / WIN_SCORE) * 100));
    return `<li class="${p.pid === me.pid ? "me" : ""}"><span class="pname"><span class="avatar" style="background:${colorOf(p.pid)}">${escapeHtml((p.name || "?").slice(0, 1))}</span>${escapeHtml(p.name)}${tags.join("")}</span><span class="pside"><span class="score">${bn(p.score || 0)}</span><span class="pbar"><i style="width:${pct}%"></i></span></span></li>`;
  }
  setInterval(() => {
    const bar = $("timer-bar"); if (!bar) return;
    if (R && R.current && cardStartAt) {
      const left = Math.max(0, 100 - ((Date.now() - cardStartAt) / 60000) * 100);
      bar.style.width = left + "%";
      bar.classList.toggle("low", left < 20);
    } else bar.style.width = "100%";
  }, 250);
  function render() {
    if (!R) return;
    const list = playersList();
    const leader = list.slice().sort((a, b) => (b.score || 0) - (a.score || 0))[0];
    $("room-code-big").textContent = code;
    $("lobby-count").textContent = `${bn(list.length)}/${bn(R.max || MAX_PLAYERS)}`;
    $("lobby-players").innerHTML = list.map((p) => playerLi(p, null)).join("");
    $("local-add").classList.toggle("hidden", ONLINE);
    $("btn-start").style.display = (!ONLINE || R.host === me.pid) ? "" : "none";
    $("game-code").textContent = code;
    $("game-round").textContent = bn(R.round || 1);
    $("scoreboard").innerHTML = list.map((p) => playerLi(p, leader && leader.score > 0 ? leader.pid : null)).join("");
    const cur = currentPid();
    const curName = cur && R.players[cur] ? R.players[cur].name : "";
    const mine = isMyTurn();
    // ----- transition effects (sound / confetti / floating emoji) -----
    if (R.spin && R.spin.n !== lastSpinN) {
      lastSpinN = R.spin.n; spinningUntil = Date.now() + 3200; sfx("spin");
      setTimeout(() => render(), 3350);
    }
    const cardKey = R.current ? R.current.by + "|" + R.current.text : "";
    if (cardKey && cardKey !== lastCardKey) { sfx("card"); cardStartAt = Date.now(); }
    lastCardKey = cardKey;
    if (R.react && R.react.n !== lastReactN) { lastReactN = R.react.n; floatEmoji(R.react.e); sfx("react"); }
    if (R.status === "finished" && lastStatus !== "finished") { sfx("win"); boom(true); }
    lastStatus = R.status;
    $("feed").innerHTML = (R.feed || []).map((f) => `<li>${escapeHtml(f)}</li>`).join("");
    document.querySelectorAll(".chat-panel").forEach((el) => el.classList.toggle("hidden", !ONLINE));
    if (R.status === "playing") {
      if (!R.current) {
        const spinning = Date.now() < spinningUntil;
        // ----- bottle stage -----
        $("spin-box").classList.remove("hidden");
        const segB = 360 / Math.max(1, list.length);
        const wKey = list.map((p) => p.pid).join(",");
        if (wKey !== wheelKey) {
          wheelKey = wKey;
          $("bottle-chips").innerHTML = list.map((p, i) => {
            const a = i * segB;
            return `<div class="chip" style="transform: rotate(${a}deg) translateY(-128px) rotate(${-a}deg)"><span class="chip-dot" style="background:${colorOf(p.pid)}">${escapeHtml((p.name || "?").slice(0, 1))}</span>${escapeHtml(p.name)}</div>`;
          }).join("");
        }
        $("bottle").style.transform = `rotate(${R.spin ? R.spin.deg : 0}deg)`;
        $("btn-spin").style.display = R.needSpin ? "" : "none";
        $("spin-result").textContent = R.needSpin ? "বোতল ঘুরিয়ে ঠিক করো এবার কার পালা!" : (spinning ? "বোতল ঘুরছে..." : `🎯 ${curName}-এর পালা এসেছে!`);
        $("turn-banner").textContent = R.needSpin ? "🌀 বোতল ঘোরাও, দেখি কার পালা!" : (mine && ONLINE ? `🎯 তোমার পালা, ${me.name}!` : `🎯 এখন ${curName}-এর পালা`);
        // ----- deal phase: others pick Random or Custom -----
        const pending = !!R.pending;
        const kindWord = R.pending ? (R.pending.type === "truth" ? "প্রশ্ন" : "টাস্ক") : "";
        $("deal-box").classList.toggle("hidden", !(pending && (!ONLINE || !mine)));
        $("loading-card").classList.toggle("hidden", !(pending && ONLINE && mine));
        if (pending) {
          $("loading-icon").textContent = R.pending.type === "truth" ? "💬" : "🔥";
          $("loading-text").textContent = R.pending.type === "truth" ? "তোমার প্রশ্ন আসছে..." : "তোমার টাস্ক আসছে...";
        }
        if (pending) {
          $("deal-title").textContent = `${curName} ${R.pending.type === "truth" ? "💬 Truth" : "🔥 Dare"} বেছেছে`;
          $("random-kind").textContent = kindWord;
          $("custom-text").placeholder = R.pending.type === "truth" ? "নিজের প্রশ্ন লেখো..." : "নিজের টাস্ক লেখো...";
        }
        $("choose-box").style.display = (mine && !R.needSpin && !spinning && !pending) ? "" : "none";
        $("wait-text").textContent = R.needSpin || spinning ? "" : (pending ? (mine ? `বাকিরা তোমার জন্য ${kindWord} ঠিক করছে...` : "") : (mine ? (ONLINE ? "" : "ফোনটা ওর হাতে দাও, সে Truth বা Dare বেছে নেবে") : `${curName} Truth বা Dare বেছে নিচ্ছে...`));
        $("play-card").classList.add("hidden");
      } else {
        const byName = R.players[R.current.by] ? R.players[R.current.by].name : "";
        $("turn-banner").textContent = `🎯 ${byName}-এর কার্ড`;
        $("choose-box").style.display = "none";
        $("wait-text").textContent = "";
        $("play-card").classList.remove("hidden");
        $("spin-box").classList.add("hidden");
        $("deal-box").classList.add("hidden");
        $("loading-card").classList.add("hidden");
        $("play-card-type").textContent = (R.current.type === "truth" ? "💬 TRUTH" : "🔥 DARE") + (R.current.customBy ? " · ✍️ Custom" : "");
        $("play-card-text").textContent = R.current.text;
        const canAct = ONLINE ? R.current.by === me.pid : true;
        $("card-actions").style.display = canAct ? "" : "none";
        $("btn-swap").style.display = R.current.customBy ? "none" : "";
        $("btn-swap").disabled = !!R.current.swapped;
        $("btn-swap").textContent = R.current.swapped ? "🔄 বদলানো হয়েছে" : "🔄 কার্ড বদলাও";
        $("proof-box").classList.toggle("hidden", !(R.current.type === "dare" && canAct && !R.current.proof));
        if (R.current.proof) { $("proof-img").src = R.current.proof; $("proof-img").classList.remove("hidden"); }
        else $("proof-img").classList.add("hidden");
        // ----- truth: written answer, visible to everyone -----
        $("answer-box").classList.toggle("hidden", !(R.current.type === "truth" && canAct && !R.current.answer));
        if (R.current.answer) {
          $("answer-view").classList.remove("hidden");
          $("answer-view").innerHTML = `💬 <b>${escapeHtml(byName)}-এর উত্তর:</b> ${escapeHtml(R.current.answer)}`;
        } else $("answer-view").classList.add("hidden");
        // ----- done button gating -----
        const doneBtn = $("btn-done");
        if (R.current.type === "truth") {
          doneBtn.disabled = !R.current.answer;
          doneBtn.textContent = R.current.answer ? "➡️ হয়ে গেছে, পরের পালা" : "🔒 আগে উত্তর Submit করো";
        } else {
          doneBtn.disabled = !R.current.proof;
          doneBtn.textContent = R.current.proof ? "✅ হয়ে গেছে" : "🔒 আগে ছবির প্রমাণ দাও";
        }
        if (!canAct) $("wait-text").textContent = R.current.type === "truth" && !R.current.answer ? `${byName} উত্তর লিখছে...` : `${byName} কাজটা শেষ করছে...`;
      }
      show("game");
    }
    if (R.status === "finished") {
      const w = R.winner && R.players[R.winner] ? R.players[R.winner].name : "";
      $("winner-text").textContent = `🎉 ${w} চ্যাম্পিয়ন!`;
      $("final-scores").innerHTML = list.slice().sort((a, b) => (b.score || 0) - (a.score || 0)).map((p) => playerLi(p, null)).join("");
      $("btn-again").style.display = (!ONLINE || R.host === me.pid) ? "" : "none";
      show("winner");
    }
  }
})();
