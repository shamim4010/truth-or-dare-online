// Truth or Dare — Online Multiplayer via Firebase Realtime Database.
// Server-relayed sync: works on any network (no peer-to-peer NAT issues).
// Falls back to local pass-and-play when no Firebase config is present.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const MAX_PLAYERS = 6, WIN_SCORE = 100;
  const bn = (n) => String(n).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);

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
      lastText: "", winner: null,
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
    if (ONLINE && roomRef) roomRef.set(R).catch(() => {});
  }
  function subscribe() {
    if (!roomRef || subscribed) return;
    subscribed = true;
    roomRef.on("value", (snap) => {
      const val = snap.val();
      if (!val) { // room deleted (host left)
        if (R) { alert("হোস্ট রুম ছেড়ে দিয়েছে, খেলা শেষ।"); }
        cleanup(false);
        show("home");
        return;
      }
      R = val;
      render();
      if (R.status === "playing") show("game");
      else if (R.status === "finished") show("winner");
      else show("lobby");
    });
  }
  function act(action) { applyAction(me.pid, action); }

  // ---------- game logic ----------
  function drawCard(type) {
    let text = window.GEN[type](R.mood);
    let guard = 0;
    while (text === R.lastText && guard++ < 8) text = window.GEN[type](R.mood);
    return text;
  }
  function applyAction(pid, a) {
    if (!R) return;
    const cur = currentPid();
    switch (a.kind) {
      case "start":
        if (pid === R.host && playersList().length >= 2) R.status = "playing";
        break;
      case "choose":
        if (ONLINE && pid !== cur) return;
        if (R.current) return;
        R.current = { type: a.type, text: drawCard(a.type), by: cur, proof: null, swapped: false };
        R.lastText = R.current.text;
        break;
      case "custom": {
        if (R.current || !a.text) return;
        if (ONLINE && pid === cur) return; // অন্যরা কার্ড দেয়
        R.current = { type: a.type, text: String(a.text).slice(0, 300), by: cur, proof: null, swapped: true, customBy: pid };
        R.lastText = R.current.text;
        break;
      }
      case "swap":
        if (!R.current || R.current.by !== cur) return;
        if (ONLINE && pid !== cur) return;
        if (R.current.swapped) return;
        R.current.text = drawCard(R.current.type);
        R.current.swapped = true; R.lastText = R.current.text;
        break;
      case "proof":
        if (!R.current || R.current.by !== cur) return;
        if (ONLINE && pid !== cur) return;
        R.current.proof = a.data;
        break;
      case "done": case "skip": {
        if (!R.current || R.current.by !== cur) return;
        if (ONLINE && pid !== cur) return;
        const delta = a.kind === "skip" ? -5 : (R.current.type === "truth" ? 10 : 15);
        const ns = Math.max(0, (R.players[cur].score || 0) + delta);
        R.players[cur].score = ns;
        R.current = null;
        if (ns >= WIN_SCORE) { R.status = "finished"; R.winner = cur; break; }
        const len = playersList().length;
        R.turn = (R.turn + 1) % len;
        if (R.turn === 0) R.round = (R.round || 1) + 1;
        break;
      }
      case "again":
        if (pid !== R.host) return;
        for (const p of playersList()) R.players[p.pid].score = 0;
        R.status = "playing"; R.winner = null; R.turn = 0; R.round = 1; R.current = null;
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
    const type = $("custom-type").value;
    const text = $("custom-text").value.trim();
    if (!text) { $("custom-status").textContent = "আগে প্রশ্ন/টাস্কটা লেখো।"; return; }
    act({ kind: "custom", type, text });
    $("custom-text").value = "";
    $("custom-status").textContent = "পাঠানো হয়েছে ✅";
  });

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
    return `<li class="${p.pid === me.pid ? "me" : ""}"><span>${escapeHtml(p.name)}${tags.join("")}</span><span class="score">${bn(p.score || 0)}</span></li>`;
  }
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
    if (R.status === "playing") {
      if (!R.current) {
        $("turn-banner").textContent = mine && ONLINE ? `🎯 তোমার পালা, ${me.name}!` : `🎯 এখন ${curName}-এর পালা`;
        $("custom-box").classList.toggle("hidden", ONLINE && mine);
        $("custom-title").textContent = `✍️ ${curName}-কে Custom প্রশ্ন/Dare দাও`;
        $("choose-box").style.display = mine ? "" : "none";
        $("wait-text").textContent = mine ? (ONLINE ? "" : "ফোনটা ওর হাতে দাও, সে Truth বা Dare বেছে নেবে") : `${curName} Truth বা Dare বেছে নিচ্ছে...`;
        $("play-card").classList.add("hidden");
      } else {
        const byName = R.players[R.current.by] ? R.players[R.current.by].name : "";
        $("turn-banner").textContent = `🎯 ${byName}-এর কার্ড`;
        $("choose-box").style.display = "none";
        $("wait-text").textContent = "";
        $("play-card").classList.remove("hidden");
        $("custom-box").classList.add("hidden");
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
        if (!canAct) $("wait-text").textContent = `${byName} কাজটা শেষ করছে...`;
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
