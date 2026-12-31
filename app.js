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
const img = (name, cls) => h("img", { src: "img/" + name, alt: "", class: cls });
// Times come from the database, so a change there also changes the wording here.
const clockTime = iso => { const t = new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }); return t === "12:00 AM" ? "midnight" : t; };
const calm = matchMedia("(prefers-reduced-motion: reduce)");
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
// ---- mission complete: the number flies out of its tile, stars and disco-ball pieces burst from it
let fxRun = 0, fxFrame = 0;
const sparkle = new Image(); sparkle.src = "img/star.webp";
function burst(x, y, count, rings, dim = .72) {
  const c = $("fx").firstElementChild, g = c.getContext("2d"), d = Math.min(devicePixelRatio || 1, 2), W = innerWidth, H = innerHeight;
  c.width = W * d; c.height = H * d; g.scale(d, d);
  const colors = ["#ff1f5e", "#ff7aa5", "#ffffff", "#b79bff", "#d9cfe0", "#ffd9e6"];
  const bits = Array.from({ length: count }, (_, i) => { const a = Math.random() * 6.283, v = 180 + Math.random() * 620;
    return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 220, r: Math.random() * 6, w: Math.random() * 14 - 7, s: i % 5 ? 5 + Math.random() * 8 : 20 + Math.random() * 26, star: i % 5 === 0, c: colors[i % 6] }; });
  let last = performance.now(); const start = last; cancelAnimationFrame(fxFrame);
  (function frame(now) {
    const t = Math.max(0, now - start) / 1000, dt = Math.min(.04, Math.max(0, now - last) / 1000); last = now;
    g.clearRect(0, 0, W, H);
    g.fillStyle = "rgba(7,4,6," + dim * Math.min(1, t * 8) * Math.max(0, Math.min(1, (1.7 - t) * 2.5)) + ")"; g.fillRect(0, 0, W, H);
    for (let i = 0; i < rings; i++) { const p = (t - i * .09) / .75; if (p <= 0 || p >= 1) continue;
      const e = 1 - (1 - p) ** 3; g.beginPath(); g.arc(x, y, e * Math.max(W, H) * .8, 0, 6.283); g.lineWidth = (1 - p) * (34 - i * 9); g.strokeStyle = ["#ff1f5e", "#ffffff", "#b79bff"][i]; g.globalAlpha = (1 - p) * .9; g.stroke(); g.globalAlpha = 1; }
    for (const b of bits) {
      b.vx *= 1 - 1.6 * dt; b.vy = b.vy * (1 - 1.6 * dt) + 900 * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.r += b.w * dt;
      g.save(); g.globalAlpha = Math.max(0, Math.min(1, (1.9 - t) * 1.6)); g.translate(b.x, b.y); g.rotate(b.r);
      if (b.star && sparkle.complete) g.drawImage(sparkle, -b.s / 2, -b.s / 2, b.s, b.s * 1.15);
      else { g.scale(1, Math.cos(t * 9 + b.w)); g.fillStyle = b.c; g.fillRect(-b.s / 2, -b.s / 2, b.s, b.s); }
      g.restore();
    }
    if (t < 1.9) fxFrame = requestAnimationFrame(frame); else $("fx").className = "";
  })(last);
  $("fx").className = "on";
}
function celebrate(n) {
  const tile = main.querySelector('[data-n="' + n + '"]'), hit = $("hit"), run = ++fxRun;
  if (navigator.vibrate) try { navigator.vibrate([30, 40, 90]); } catch {}
  if (!tile || !hit.animate) return;
  hit.children[1].textContent = n; hit.getAnimations({ subtree: true }).forEach(a => a.cancel());
  if (calm.matches) { $("fx").className = "on"; hit.animate({ opacity: [0, 1, 1, 0] }, 1100).onfinish = () => { if (run === fxRun) $("fx").className = ""; }; return; }
  const b = tile.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2, dx = x - innerWidth / 2, dy = y - innerHeight * .42;
  burst(x, y, 85, 3);
  tile.animate({ transform: ["rotateY(0) scale(1)", "rotateY(200deg) scale(1.35)", "rotateY(360deg) scale(1)"] }, { duration: 700, easing: "cubic-bezier(.3,1.3,.5,1)" });
  hit.animate([{ opacity: 0, transform: `translate(${dx}px,${dy}px) scale(.12)` }, { opacity: 1, transform: "translate(0,0) scale(1.18)", offset: .24, easing: "ease-out" }, { opacity: 1, transform: "scale(.96)", offset: .34 }, { opacity: 1, transform: "scale(1)", offset: .42 }, { opacity: 1, transform: "scale(1.03)", offset: .8, easing: "ease-in" }, { opacity: 0, transform: "translateY(-60px) scale(1.25)" }], 1500);
  hit.children[0].animate({ transform: ["rotate(-140deg) scale(.3)", "rotate(8deg) scale(1.1)", "rotate(18deg) scale(1)"] }, { duration: 1500, easing: "cubic-bezier(.15,.9,.3,1)" });
  hit.children[2].animate([{ opacity: 0, transform: "scale(2.6) rotate(-14deg)" }, { opacity: 0, transform: "scale(2.6) rotate(-14deg)", offset: .22 }, { opacity: 1, transform: "scale(.92) rotate(-4deg)", offset: .36 }, { opacity: 1, transform: "scale(1) rotate(-4deg)", offset: .42 }, { opacity: 1, transform: "scale(1) rotate(-4deg)" }], 1500);
}
function party() { if (!calm.matches) burst(innerWidth / 2, innerHeight * .4, 130, 3, .15); }
function mark(n, v) {
  if (["locked", "released"].includes(phase())) { toast("Scoring is closed."); return draw(); }
  pending[n] = v; mutations++; savePending(); draw(); flush();
  if (v) celebrate(n);
}

// ---- screens
function offline() {
  main.replaceChildren(h("div", { class: "join" }, h("h2", {}, "Can’t connect"), h("p", {}, "Check your signal or the party Wi-Fi."),
    h("button", { class: "btn", onclick: poll }, "Try again")));
}
function joinScreen() {
  const name = h("input", { id: "name", maxlength: 20, autocomplete: "nickname", autocapitalize: "words", enterkeyhint: "go", required: true, placeholder: "Enter agent name", "aria-label": "Agent name" });
  const err = h("p", { class: "err", role: "alert" }), btn = h("button", { class: "btn", disabled: true }, "Start your missions");
  const ready = () => btn.disabled = !name.value.trim();
  name.addEventListener("input", () => { err.textContent = ""; ready(); });
  const submit = async e => {
    e.preventDefault();
    const n = name.value.trim();
    if (!n) { err.textContent = "Type a name first."; return name.focus(); }
    btn.disabled = true; err.textContent = "";
    try {
      let t = store.get("newtoken"); if (!t) store.set("newtoken", t = uuid());
      const s = await rpc("join_game", { p_name: n, p_token: t });
      if (s.error) err.textContent = { name_taken: "That name is taken. Try another one.", full: "The game is full. Ask your host." }[s.error] || "Use a name of 1 to 20 characters.";
      else { token = t; store.set("token", token); store.del("newtoken"); me = s; skew = Date.parse(s.now) - Date.now(); tab = "how"; name.blur(); scrollTo(0, 0); return draw(); }
    } catch { err.textContent = "Can’t connect. Check your signal and try again."; }
    ready();
  };
  return h("div", { class: "join" },
    h("div", { class: "stage" }, img("barrel.svg", "barrel"), img("disco.webp", "ball"), img("star.webp", "s star"), img("cherry.webp", "s cherry"), img("shades.webp", "s shades")),
    h("h2", { class: "title" }, "Start your secret missions"), h("p", { class: "lead" }, "Most completed by 11:30 PM wins"),
    h("form", { onsubmit: submit, novalidate: true }, name, err, btn),
    h("button", { class: "link", onclick: () => { sheet.replaceChildren(h("h2", {}, "How to play"), steps(), h("button", { class: "btn", onclick: () => sheet.close() }, "Got it")); sheet.showModal(); } }, "How does it work?"));
}
const steps = () => h("ol", { class: "steps" }, [
  ["draw.webp", "Draw one mission", "Grab one slip from the bowl. Keep it secret."],
  ["tap.webp", "Complete with someone secretly", "Then mark the number complete in the Missions tab."],
  ["swap.webp", "Swap and repeat", "Trade slips with your partner. In a group? Swap with the last person."]
].map(([pic, title, text]) => h("li", {}, img(pic), h("div", {}, h("b", {}, title), h("span", {}, text)))));
function howTab() {
  return h("div", { class: "how" }, h("h2", {}, "How to play"), steps(),
    h("p", { class: "win" }, "Whoever completes the most by " + clockTime(me.lock_at) + " wins"),
    h("button", { class: "btn", onclick: () => go("missions") }, "Go to my missions"),
    h("p", { class: "note" }, "Each mission counts once. The leaderboard goes dark at " + clockTime(me.hide_at) + ". In a tie, whoever got there first wins."),
    h("button", { class: "hostlink", onclick: () => { location.hash = "host"; scrollTo(0, 0); } }, "Host"));
}
function dial() {
  const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"); s.setAttribute("viewBox", "0 0 120 120");
  for (let i = 0; i < MISSIONS; i++) { const l = document.createElementNS(NS, "line");
    for (const [k, v] of Object.entries({ x1: 60, x2: 60, y1: 4, y2: 13, transform: "rotate(" + i * 360 / MISSIONS + " 60 60)" })) l.setAttribute(k, v); s.append(l); }
  return h("div", { class: "dial" }, s, h("b", { id: "count" }));
}
function missionsTab() {
  const closed = ["locked", "released"].includes(phase());
  return [h("div", { class: "score" }, dial(), h("div", {}, h("h2", {}, "Agent " + me.name), h("p", { id: "label" }), h("p", { id: "left" }))),
    h("p", { class: "soft" }, closed ? "These are the missions you completed." : "Tap your slip’s number to mark it complete."),
    h("ul", { class: "grid" }, Array.from({ length: MISSIONS }, (_, i) => h("li", {}, h("button", { class: "tile", "data-n": i + 1, disabled: closed,
      "aria-label": "Mission " + (i + 1), onclick: () => done().has(i + 1)
        ? mark(i + 1, false)
        : confirmSheet("Mission " + (i + 1) + " complete?", "Make sure the number matches your slip.", "Yes, mark it complete", () => mark(i + 1, true)) }, String(i + 1)))))];
}
function fillMissions() {
  const d = done();
  $("count").textContent = d.size; $("label").textContent = d.size === 1 ? "mission complete" : "missions complete"; $("left").textContent = ["locked", "released"].includes(phase()) ? "Scoring is closed." : "Scoring ends at " + clockTime(me.lock_at) + ".";
  main.querySelectorAll(".dial line").forEach((l, i) => l.classList.toggle("on", i < d.size));
  for (const b of main.querySelectorAll(".tile")) b.setAttribute("aria-pressed", d.has(+b.dataset.n));
}
const rows = (list, extra) => h("ol", { class: "rows" }, list.map(p => h("li", { class: (p.me ? "me " : "") + (p.score && p.rank < 4 ? "top" : "") },
  h("span", { class: "r" }, p.score ? String(p.rank) : "–"), p.me ? img("shades.webp") : null, h("span", { class: "n" }, p.name, p.me ? h("span", { class: "you" }, "You") : null),
  h("span", { class: "s" }, String(p.score)), extra ? extra(p) : null)));
function winnerCard(list, title, reveal) {
  const w = list[0];
  if (reveal) setTimeout(party, 150);
  return h("section", { class: "card" + (reveal ? " reveal" : "") }, img("disco.webp"), h("p", { class: "fine" }, title),
    w && w.score ? [h("p", { class: "winner" }, w.name), h("p", {}, missions(w.score) + " completed")] : h("p", {}, "Nobody has completed a mission yet."));
}
function boardTab() {
  const p = phase();
  if (p === "hidden") return h("section", { class: "card" }, img("clock.webp"), h("h2", {}, "The leaderboard has gone dark"),
    h("p", {}, "Keep going, your missions still count until " + clockTime(me.lock_at) + ". The winner is revealed after that."));
  if (p === "locked") return h("section", { class: "card" }, img("disco.webp"), h("h2", {}, "Time’s up, agents"),
    h("p", {}, "The winner is about to be announced. Results will show up here."));
  if (p === "released") return [winnerCard(me.board, "Tonight’s top agent", true), h("h2", {}, "Final leaderboard"), rows(me.board)];
  return [h("h2", {}, "Leaderboard"), rows(me.board || [])];
}

// ---- host page (#host)
async function hostCall(fn, args) {
  try {
    const s = await rpc(fn, { p_code: store.get("host"), ...args });
    if (s.error) toast(s.error === "too_early" ? "You can release the results after " + clockTime(host.lock_at) + "." : "That didn’t work. Try again."); else host = s;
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
  const status = { open: "The game is on. Guests can see the leaderboard until " + clockTime(host.hide_at) + ".", hidden: "Guests can’t see the leaderboard now. Scoring ends at " + clockTime(host.lock_at) + ".",
    locked: "Scoring is closed. Only you can see the winner.", released: "Everyone can see the final leaderboard." }[p];
  return [backLink(), h("h2", {}, "Host page"), h("p", {}, status), winnerCard(host.board, over ? "The winner is" : "In the lead"),
    p === "released"
      ? h("button", { class: "btn plain", onclick: () => hostCall("host_release", { p_released: false }) }, "Hide the results again")
      : h("button", { class: "btn", disabled: !over, onclick: () => confirmSheet("Release the results?", "Everyone’s phone will show the winner and the final leaderboard.", "Release to everyone", () => hostCall("host_release", { p_released: true })) }, "Release the results"),
    over ? null : h("p", { class: "fine", style: "margin-top:12px" }, "This button turns on at " + clockTime(host.lock_at) + "."),
    h("section", { style: "margin:22px 0 12px" }, h("h2", {}, host.board.length + (host.board.length === 1 ? " guest" : " guests")),
      host.board.length ? rows(host.board, g => h("button", { "aria-label": "Remove " + g.name, onclick: () => confirmSheet("Remove " + g.name + "?", "Their score will be deleted. This can’t be undone.", "Remove guest", () => hostCall("host_remove", { p_player: g.id })) }, "Remove")) : h("p", {}, "Nobody has joined yet.")),
    h("button", { class: "link", onclick: () => confirmSheet("Clear the whole game?", "This deletes every guest and score, and can’t be undone. Use it before the party to clear test players. Type CLEAR to confirm.", "Clear the game", () => hostCall("host_reset", {}), "CLEAR") }, "Clear all guests and scores"),
    h("button", { class: "link", onclick: () => confirmSheet("Restart as a first-time guest?", "This phone will open the join screen, like a new guest’s phone. " + (me ? me.name + " stays on the leaderboard, so pick a different name or remove " + me.name + " first." : token ? "Your current player stays on the leaderboard, so pick a different name or remove it first." : ""), "Restart on this phone", restartAsGuest) }, "Restart as a first-time guest")].filter(Boolean);
}

// ---- countdown in the header to when scoring closes, on New York time whatever the phone is set to
function tick() {
  const left = Math.ceil((Date.parse((me || host || {}).lock_at || CONFIG.closes) - Date.now() - skew) / 1000), c = $("clock"), two = n => String(n).padStart(2, "0");
  const d = Math.floor(left / 86400);
  c.hidden = false;
  c.firstElementChild.textContent = left > 0 ? "Time left" : Date.now() + skew < Date.parse(CONFIG.midnight) ? "Time’s up" : "Happy New Year!";
  c.lastElementChild.textContent = left > 0 ? (d ? d + (d === 1 ? " day " : " days ") : "") + two(Math.floor(left / 3600) % 24) + ":" + two(Math.floor(left / 60) % 60) + ":" + two(left % 60) : "";
}

// ---- drawing. Screens are rebuilt only when what they show has changed.
function go(t) { tab = t; $("toast").className = ""; scrollTo(0, 0); draw(); }
function draw() {
  let key, make;
  if (isHost()) { key = "host" + (host ? JSON.stringify([host.phase, host.board]) : ""); make = host ? hostScreen : hostLogin; }
  else if (!token) { key = "join"; make = joinScreen; }
  else if (!me) { key = "load"; make = () => h("p", { class: "loading" }, "Loading…"); }
  else if (tab === "missions") { key = "missions" + me.name + ["locked", "released"].includes(phase()); make = missionsTab; }
  else if (tab === "board") { key = "board" + phase() + (["open", "released"].includes(phase()) ? JSON.stringify(me.board) : ""); make = boardTab; }
  else { key = "how" + me.hide_at + me.lock_at; make = howTab; }
  if (key !== drawn) { drawn = key; const x = make(); main.replaceChildren(...[x].flat()); }
  const playing = !isHost() && token && me;
  $("tabs").hidden = !playing; document.body.classList.toggle("joining", !isHost() && !token);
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
