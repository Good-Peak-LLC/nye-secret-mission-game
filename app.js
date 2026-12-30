"use strict";
(() => {
const MISSIONS = 53, POLL_MS = 8000;
const $ = id => document.getElementById(id), main = $("main"), sheet = $("sheet");

// ---- storage (some in-app browsers block it, so keep a copy in memory)
const mem = {};
const store = {
  get(k) { try { return localStorage.getItem("sm." + k) ?? mem[k] ?? null; } catch { return mem[k] ?? null; } },
  set(k, v) { mem[k] = v; try { localStorage.setItem("sm." + k, v); } catch {} },
  del(k) { delete mem[k]; try { localStorage.removeItem("sm." + k); } catch {} }
};

// ---- helpers. Names are always added as text, never as HTML.
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids.flat().filter(k => k != null));
  return e;
}
function star() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 100 100"); s.setAttribute("class", "star"); s.setAttribute("aria-hidden", "true");
  let d = "";
  for (let i = 0; i < 32; i++) {
    const r = i % 2 ? 13 : i % 4 ? 34 : 49, a = i * Math.PI / 16;
    d += (i ? "L" : "M") + (50 + r * Math.sin(a)).toFixed(1) + " " + (50 - r * Math.cos(a)).toFixed(1);
  }
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d + "z"); s.append(p);
  return s;
}
const missions = n => n + (n === 1 ? " mission" : " missions");
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  return [...b].map(x => x.toString(16).padStart(2, "0")).join("").replace(/(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}
async function rpc(fn, args) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 12000);
  try {
    const r = await fetch(CONFIG.url + "/rest/v1/rpc/" + fn, { method: "POST", signal: c.signal,
      headers: { apikey: CONFIG.key, "Content-Type": "application/json" }, body: JSON.stringify(args) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
let toastTimer;
function toast(msg, label, act) {
  const t = $("toast"); clearTimeout(toastTimer);
  t.replaceChildren(h("span", {}, msg), label ? h("button", { onclick: () => { t.className = ""; act(); } }, label) : "");
  t.className = "on"; toastTimer = setTimeout(() => t.className = "", 5000);
}
function confirmSheet(title, text, yes, act, field) {
  const input = field && h("input", { id: "sure", autocomplete: "off", autocapitalize: "characters", "aria-label": "Type " + field });
  const go = h("button", { class: "btn", disabled: !!field, onclick: () => { sheet.close(); act(); } }, yes);
  if (input) input.addEventListener("input", () => go.disabled = input.value.trim().toUpperCase() !== field);
  sheet.replaceChildren(h("h2", {}, title), h("p", {}, text), input || "", go, h("button", { class: "btn plain", onclick: () => sheet.close() }, "Cancel"));
  sheet.showModal();
}
sheet.addEventListener("click", e => { if (e.target === sheet) sheet.close(); });

// ---- state
let me = null, token = store.get("token"), tab = "missions", skew = 0, mutations = 0, flushing = false, host = null, drawn = "";
let pending = {};
try { pending = JSON.parse(store.get("pending") || "{}"); } catch {}
const savePending = () => store.set("pending", JSON.stringify(pending));
const isHost = () => location.hash === "#host";
const done = () => {
  const s = new Set(me.missions);
  for (const [n, v] of Object.entries(pending)) v ? s.add(+n) : s.delete(+n);
  return s;
};
// Phones can sit on an old answer while offline, so also check the clock here.
function phase() {
  const now = Date.now() + skew;
  if (me.phase === "released") return "released";
  if (now >= Date.parse(me.lock_at)) return "locked";
  return now >= Date.parse(me.hide_at) ? "hidden" : me.phase;
}
function signOut() { token = null; me = null; pending = {}; store.del("token"); store.del("pending"); drawn = ""; }
function accept(s) {
  if (s.error === "unknown_player") { signOut(); draw(); toast("Please join the game again."); return false; }
  if (s.error) return false;
  const was = me && me.phase;
  me = s; skew = Date.parse(s.now) - Date.now();
  if (was && was !== "released" && s.phase === "released") { tab = "board"; scrollTo(0, 0); }
  return true;
}

// ---- syncing
async function poll() {
  if (document.hidden) return;
  try {
    if (isHost()) { if (host) { const s = await rpc("host_state", { p_code: store.get("host") }); if (!s.error && host) { host = s; skew = Date.parse(s.now) - Date.now(); draw(); } } return; }
    if (!token) return;
    if (Object.keys(pending).length) return flush();
    const seq = mutations, t = token, s = await rpc("get_state", { p_token: t });
    if (seq === mutations && t === token && accept(s)) draw();
  } catch { if (!me && token && !isHost()) offline(); }
}
async function flush() {
  if (flushing || !token) return;
  flushing = true;
  try {
    for (let k; token && (k = Object.keys(pending)[0]);) {
      const v = pending[k], s = await rpc("set_mission", { p_token: token, p_mission: +k, p_done: v });
      if (s.error === "unknown_player") { accept(s); return; }
      if (s.error) {
        pending = {}; savePending(); mutations++;
        if (s.error === "closed") toast("Scoring is closed, so that one didn’t count.");
        const now = await rpc("get_state", { p_token: token }); accept(now); break;
      }
      if (pending[k] === v) delete pending[k];
      savePending(); accept(s);
    }
  } catch { if (Object.keys(pending).length) toast("No connection. We’ll save it when you’re back online."); }
  finally { flushing = false; draw(); }
}
function mark(n, v) {
  if (["locked", "released"].includes(phase())) { toast("Scoring is closed."); return draw(); }
  pending[n] = v; mutations++; savePending(); draw(); flush();
  if (v) toast("Mission " + n + " complete!", "Undo", () => mark(n, false));
}

// ---- screens
function offline() {
  main.replaceChildren(h("div", { class: "join" }, h("h2", {}, "Can’t connect"), h("p", {}, "Check your signal or the party Wi-Fi."),
    h("button", { class: "btn", onclick: poll }, "Try again")));
}
function joinScreen() {
  const taken = { on: false };
  const name = h("input", { id: "name", maxlength: 20, autocomplete: "nickname", autocapitalize: "words", enterkeyhint: "go", required: true });
  const pin = h("input", { id: "pin", maxlength: 4, inputmode: "numeric", autocomplete: "off" });
  const pinBox = h("div", { hidden: true }, h("label", { for: "pin" }, "Your 4-digit rejoin code"), pin);
  const err = h("p", { class: "err", role: "alert" });
  const btn = h("button", { class: "big" }, h("span", {}, "Join the game"));
  name.addEventListener("input", () => { taken.on = false; pinBox.hidden = true; err.textContent = ""; });
  const submit = async e => {
    e.preventDefault();
    const n = name.value.trim();
    if (!n) { err.textContent = "Type a name first."; return name.focus(); }
    btn.disabled = true; err.textContent = "";
    try {
      let t = store.get("newtoken"); if (!t) store.set("newtoken", t = uuid());
      const s = taken.on ? await rpc("rejoin_game", { p_name: n, p_pin: pin.value }) : await rpc("join_game", { p_name: n, p_token: t });
      if (s.error === "name_taken") {
        taken.on = true; pinBox.hidden = false;
        err.textContent = "That name is taken. Try another, or enter your code if it’s you.";
      } else if (s.error) {
        err.textContent = { wrong_pin: "That code isn’t right. Your host can look it up.", too_many: "Too many tries. Wait two minutes.",
          full: "The game is full. Ask your host." }[s.error] || "Use a name of 1 to 20 characters.";
      } else {
        const back = taken.on; token = s.token || t; store.set("token", token); store.del("newtoken");
        me = s; skew = Date.parse(s.now) - Date.now(); tab = back ? "missions" : "how"; scrollTo(0, 0); return draw();
      }
    } catch { err.textContent = "Can’t connect. Check your signal and try again."; }
    btn.disabled = false;
  };
  return h("div", { class: "join" }, h("h2", {}, "Your mission starts now"),
    h("p", {}, "Meet people, complete missions, win at midnight."),
    h("form", { onsubmit: submit, novalidate: true }, h("label", { for: "name" }, "Pick a username"), name, pinBox, err, btn),
    h("button", { class: "link", onclick: () => { sheet.replaceChildren(rules(), h("button", { class: "btn", onclick: () => sheet.close() }, "Got it")); sheet.showModal(); } }, "How does it work?"));
}
function rules() {
  return h("section", { class: "paper" }, h("h2", {}, "How to play"), h("ol", {},
    h("li", {}, "Draw a secret mission from the bowl. Keep it to yourself."),
    h("li", {}, "Find someone at the party and complete your mission with them."),
    h("li", {}, "Tap your mission’s number in this app to mark it complete."),
    h("li", {}, "Swap papers with that person. If your mission took more than one person, swap with the last one."),
    h("li", {}, "Repeat until midnight. Whoever has completed the most missions wins."),
  ), h("p", {}, "Each mission counts once per person. The leaderboard goes dark at 11:30 PM, so the winner stays a surprise. If there’s a tie, whoever got there first wins."));
}
function howTab() {
  return [rules(), h("button", { class: "btn", onclick: () => go("missions") }, "Go to my missions"),
    h("div", { class: "card mid", style: "margin-top:20px" }, h("p", {}, "Your rejoin code"), h("p", { class: "pin" }, me.pin),
      h("p", { class: "fine", style: "margin:0" }, "You only need this if you switch phones or browsers.")),
    h("button", { class: "btn plain", onclick: () => { location.hash = "host"; scrollTo(0, 0); } }, "Host page")];
}
function missionsTab() {
  const closed = ["locked", "released"].includes(phase());
  return [h("div", { class: "score" }, h("b", { id: "count" }), h("div", {}, h("h2", { id: "label" }), h("p", { id: "left" }))),
    h("p", {}, closed ? "These are the missions you completed." : "Tap the number on your paper once you’ve completed that mission."),
    h("ul", { class: "grid" }, Array.from({ length: MISSIONS }, (_, i) => h("li", {}, h("button", { class: "tile", "data-n": i + 1, disabled: closed,
      "aria-label": "Mission " + (i + 1), onclick: () => done().has(i + 1)
        ? confirmSheet("Unmark mission " + (i + 1) + "?", "It will no longer count toward your score.", "Unmark it", () => mark(i + 1, false))
        : mark(i + 1, true) }, String(i + 1)))))];
}
function fillMissions() {
  const d = done();
  $("count").textContent = d.size; $("label").textContent = d.size === 1 ? "mission complete" : "missions complete"; $("left").textContent = ["locked", "released"].includes(phase()) ? "Scoring is closed." : "Scoring ends at midnight.";
  for (const b of main.querySelectorAll(".tile")) b.setAttribute("aria-pressed", d.has(+b.dataset.n));
}
const rows = (list, extra) => h("ol", { class: "rows" }, list.map(p => h("li", { class: p.me ? "me" : "" },
  h("span", { class: "r" }, p.score ? String(p.rank) : "–"), h("span", { class: "n" }, p.name + (p.me ? " (you)" : ""), extra ? h("small", {}, "Rejoin code " + p.pin) : null),
  h("span", { class: "s" }, String(p.score)), extra ? extra(p) : null)));
function winnerCard(list, title, reveal) {
  const w = list[0];
  return h("section", { class: "card mid" + (reveal ? " reveal" : "") }, star(), h("h2", {}, title),
    w && w.score ? [h("p", { class: "winner" }, w.name), h("p", { style: "margin:0" }, missions(w.score) + " completed")] : h("p", {}, "Nobody has completed a mission yet."));
}
function boardTab() {
  const p = phase();
  if (p === "hidden") return h("section", { class: "card mid" }, star(), h("h2", {}, "The leaderboard has gone dark"),
    h("p", {}, "The winner is a secret until after midnight. Keep going, your missions still count."));
  if (p === "locked") return h("section", { class: "card mid" }, star(), h("h2", {}, "Time’s up. Happy New Year!"),
    h("p", {}, "Your host is about to reveal the winner. Results will show up here."));
  if (p === "released") return [winnerCard(me.board, "Tonight’s top agent", true), h("section", { class: "card" }, h("h2", {}, "Final leaderboard"), rows(me.board))];
  return h("section", { class: "card" }, h("h2", {}, "Leaderboard"), rows(me.board || []));
}

// ---- host page (#host)
async function hostCall(fn, args) {
  try {
    const s = await rpc(fn, { p_code: store.get("host"), ...args });
    if (s.error) toast(s.error === "too_early" ? "You can release the results after midnight." : "That didn’t work. Try again."); else host = s;
  } catch { toast("Can’t connect. Try again."); }
  draw();
}
const backLink = () => h("button", { class: "link", type: "button", onclick: () => { location.hash = ""; scrollTo(0, 0); } }, "Back to the game");
function hostLogin() {
  const code = h("input", { id: "code", inputmode: "numeric", autocomplete: "off" }), err = h("p", { class: "err", role: "alert" });
  const enter = async c => {
    try {
      // The code is traded once for a private pass kept on this phone, so wrong guesses by others can't lock the host out.
      const s = await rpc("host_login", { p_code: c });
      if (s.error) err.textContent = s.error === "too_many" ? "Too many wrong codes. Try again in 10 minutes." : "That host code isn’t right.";
      else { store.set("host", s.pass); host = s; draw(); }
    } catch { err.textContent = "Can’t connect. Try again."; }
  };
  if (store.get("host")) rpc("host_state", { p_code: store.get("host") }).then(s => { if (s.error) store.del("host"); else { host = s; draw(); } }).catch(() => {});
  return h("form", { class: "join", onsubmit: e => { e.preventDefault(); enter(code.value.trim()); } }, h("h2", {}, "Host page"),
    h("label", { for: "code" }, "Host code"), code, err, h("button", { class: "btn" }, "Open"), backLink());
}
// Forgets the player on this phone only. The host stays signed in.
function restartAsGuest() { signOut(); store.del("newtoken"); mutations++; location.hash = ""; scrollTo(0, 0); }
function hostScreen() {
  const p = host.phase, over = p === "locked" || p === "released";
  const status = { open: "The game is on. Guests can see the leaderboard until 11:30 PM on New Year’s Eve.", hidden: "Guests can’t see the leaderboard now. Scoring ends at midnight.",
    locked: "Scoring is closed. Only you can see the winner.", released: "Everyone can see the final leaderboard." }[p];
  return [backLink(), h("h2", {}, "Host page"), h("p", {}, status), winnerCard(host.board, over ? "The winner is" : "In the lead"),
    p === "released"
      ? h("button", { class: "btn plain", onclick: () => hostCall("host_release", { p_released: false }) }, "Hide the results again")
      : h("button", { class: "btn", disabled: !over, onclick: () => confirmSheet("Release the results?", "Everyone’s phone will show the winner and the final leaderboard.", "Release to everyone", () => hostCall("host_release", { p_released: true })) }, "Release the results"),
    over ? null : h("p", { class: "fine", style: "margin-top:12px" }, "This button turns on at midnight."),
    h("section", { class: "card", style: "margin-top:20px" }, h("h2", {}, host.board.length + (host.board.length === 1 ? " guest" : " guests")),
      host.board.length ? rows(host.board, g => h("button", { "aria-label": "Remove " + g.name, onclick: () => confirmSheet("Remove " + g.name + "?", "Their score will be deleted. This can’t be undone.", "Remove guest", () => hostCall("host_remove", { p_player: g.id })) }, "Remove")) : h("p", {}, "Nobody has joined yet.")),
    h("button", { class: "link", onclick: () => confirmSheet("Clear the whole game?", "This deletes every guest and score, and can’t be undone. Use it before the party to clear test players. Type CLEAR to confirm.", "Clear the game", () => hostCall("host_reset", {}), "CLEAR") }, "Clear all guests and scores"),
    h("button", { class: "link", onclick: () => confirmSheet("Restart as a first-time guest?", "This phone will open the join screen, like a new guest’s phone. " + (me ? me.name + " stays on the leaderboard, so pick a different name or remove " + me.name + " first." : token ? "Your current player stays on the leaderboard, so pick a different name or remove it first." : ""), "Restart on this phone", restartAsGuest) }, "Restart as a first-time guest")].filter(Boolean);
}

// ---- countdown in the header, on New York time whatever the phone is set to
function tick() {
  const left = Math.ceil((Date.parse(me ? me.lock_at : CONFIG.midnight) - Date.now() - skew) / 1000), c = $("clock"), two = n => String(n).padStart(2, "0");
  const d = Math.floor(left / 86400);
  c.hidden = false;
  c.firstElementChild.textContent = left > 0 ? "Midnight in" : "Happy New Year!";
  c.lastElementChild.textContent = left > 0 ? (d ? d + (d === 1 ? " day " : " days ") : "") + two(Math.floor(left / 3600) % 24) + ":" + two(Math.floor(left / 60) % 60) + ":" + two(left % 60) : "";
}

// ---- drawing. Screens are rebuilt only when what they show has changed.
function go(t) { tab = t; scrollTo(0, 0); draw(); }
function draw() {
  let key, make;
  if (isHost()) { key = "host" + (host ? JSON.stringify([host.phase, host.board]) : ""); make = host ? hostScreen : hostLogin; }
  else if (!token) { key = "join"; make = joinScreen; }
  else if (!me) { key = "load"; make = () => h("p", { class: "loading" }, "Loading…"); }
  else if (tab === "missions") { key = "missions" + ["locked", "released"].includes(phase()); make = missionsTab; }
  else if (tab === "board") { key = "board" + phase() + (["open", "released"].includes(phase()) ? JSON.stringify(me.board) : ""); make = boardTab; }
  else { key = "how" + me.pin; make = howTab; }
  if (key !== drawn) { drawn = key; const x = make(); main.replaceChildren(...[x].flat()); }
  const playing = !isHost() && token && me;
  $("tabs").hidden = !playing; $("who").textContent = isHost() ? "" : playing ? "Agent " + me.name : "New Year’s Eve";
  if (playing) {
    if (tab === "missions") fillMissions();
    for (const b of $("tabs").children) b.dataset.tab === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current");
  }
}
$("tabs").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { go(b.dataset.tab); poll(); } });
addEventListener("hashchange", () => { drawn = ""; draw(); poll(); });
document.addEventListener("visibilitychange", poll);
addEventListener("online", poll);
setInterval(() => { if (me && !isHost()) draw(); }, 5000);
(function loop() { setTimeout(() => { poll(); loop(); }, POLL_MS + Math.random() * 2000); })();
setInterval(tick, 1000); tick();
draw(); poll();
})();
